// Whether a session may be recorded, and keeping Zoom in step with that.
// Zoom records by itself only while everyone in the session has said yes. Teams
// never starts recording by itself, so there the coach is simply told.
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { recordAudit } from "@/lib/data/audit";
import { consentEmail, currentText, getSessionConsent, saveRecords } from "@/lib/data/consent";
import { sendWithdrawnEmails } from "@/lib/data/consent-emails";
import { sendIntegrationFailureAlert } from "@/lib/data/monitoring-alerts";
import { hoursUntilSession, isSessionInPast } from "@/lib/slotHelpers";
import { sessionStartMs } from "@/lib/timezone";
import { setZoomAutoRecording, zoomPoolConfigured } from "@/lib/zoom/client";

/** Everyone booked into the same session, and whether it may be recorded. */
async function sessionOf(bookingId: string) {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      projectId: true, adminId: true, dateKey: true, time: true, status: true,
      project: { select: { recordingPermission: true, timezone: true, durationMinutes: true } },
    },
  });
  if (!booking || booking.status === "cancelled" || booking.status === "rescheduled") return null;
  const { projectId, adminId, dateKey, time, project } = booking;
  const people = await db.booking.findMany({
    where: { projectId, adminId, dateKey, time, status: { in: ["confirmed", "completed"] } },
    select: { id: true, recordingChoice: true, zoomMeetingId: true, zoomAutoRecord: true },
  });
  return {
    projectId,
    people,
    record: project.recordingPermission && people.every((p) => p.recordingChoice === "given"),
    over: hoursUntilSession(dateKey, time, project.timezone) + project.durationMinutes / 60 < 0,
  };
}

export async function mayRecord(bookingId: string): Promise<boolean> {
  return (await sessionOf(bookingId))?.record ?? false;
}

/**
 * Makes Zoom's automatic recording match what people have said. Returns false if
 * it should be off and Zoom couldn't be told; the reminder job tries again.
 */
export async function syncRecording(bookingId: string): Promise<boolean> {
  // Checked again after each change, in case someone answered in the meantime.
  for (let i = 0; i < 4; i++) {
    const session = await sessionOf(bookingId);
    if (!session || session.over) return true;
    const wrong = session.people.filter((p) => p.zoomMeetingId && p.zoomAutoRecord !== session.record);
    if (wrong.length === 0) return true;
    for (const { id, zoomMeetingId } of wrong) {
      try {
        if (!zoomPoolConfigured()) throw new Error("Zoom isn't set up");
        await setZoomAutoRecording(zoomMeetingId!, session.record);
        await db.booking.update({ where: { id }, data: { zoomAutoRecord: session.record } });
      } catch (err) {
        log("error", "zoom", "Failed to change Zoom's automatic recording", { bookingId: id, zoomMeetingId, record: session.record, error: String(err) });
        if (session.record) return true; // Not recording is always safe.
        await sendIntegrationFailureAlert({
          projectId: session.projectId, bookingId: id, failureType: "recording_not_stopped",
          detail: "Zoom is still set to record this session by itself, but someone hasn't given permission. We'll keep trying. Please switch it off in Zoom, or stop the recording when the session starts.",
        }).catch(() => {});
        return false;
      }
    }
  }
  return true;
}

const upcomingFrom = () => new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);

/** Puts right any session where Zoom doesn't match, except those made before we asked. */
export async function syncAllRecording(projectId?: string): Promise<void> {
  const bookings = await db.booking.findMany({
    where: {
      status: "confirmed", zoomMeetingId: { not: null }, zoomAutoRecord: { not: null }, dateKey: { gte: upcomingFrom() },
      project: { deletedAt: null }, ...(projectId ? { projectId } : {}),
    },
    select: { id: true, zoomAutoRecord: true },
  });
  const consent = await getSessionConsent(bookings.map((b) => b.id));
  for (const b of bookings) {
    if (consent.get(b.id)?.canRecord !== b.zoomAutoRecord) await syncRecording(b.id);
  }
}

/** Upcoming Zoom sessions that will record by themselves without everyone's permission. */
export async function listSessionsStillRecording(ownerId?: string) {
  const bookings = await db.booking.findMany({
    where: {
      status: "confirmed", zoomMeetingId: { not: null }, OR: [{ zoomAutoRecord: null }, { zoomAutoRecord: true }],
      dateKey: { gte: upcomingFrom() }, project: { deletedAt: null, ...(ownerId ? { ownerId } : {}) },
    },
    select: {
      id: true, participantName: true, dateKey: true, time: true, admin: { select: { name: true } },
      project: { select: { name: true, timezone: true, durationMinutes: true } },
    },
  });
  const consent = await getSessionConsent(bookings.map((b) => b.id));
  return bookings
    .map((b) => ({ ...b, startMs: sessionStartMs(b.dateKey, b.time, b.project.timezone), why: consent.get(b.id)!.recording }))
    .filter((b) => consent.get(b.id)!.zoomStillOn && b.startMs + b.project.durationMinutes * 60000 > Date.now())
    .sort((a, b) => a.startMs - b.startMs);
}

/** Turns off automatic recording for all of those. Never touches a recording already made. */
export async function stopSessionsStillRecording(ownerId?: string): Promise<{ stopped: number; failed: number }> {
  let stopped = 0;
  const sessions = await listSessionsStillRecording(ownerId);
  for (const session of sessions) if (await syncRecording(session.id)) stopped++;
  return { stopped, failed: sessions.length - stopped };
}

/** Someone changing their mind on their booking page. They can say no at any time, even afterwards. */
export async function setRecordingPermission(
  bookingId: string, allow: boolean, textId?: string,
): Promise<{ ok: true } | { ok: false; reason: "wording_changed" | "changed" }> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      projectId: true, participantName: true, participantEmail: true, dateKey: true, time: true, recordingChoice: true,
      project: { select: { recordingPermission: true, timezone: true } },
    },
  });
  if (!booking) return { ok: false, reason: "changed" };
  const { projectId, participantName: name, participantEmail: email, recordingChoice: before } = booking;
  if (allow && (!booking.project.recordingPermission || isSessionInPast(booking.dateKey, booking.time, booking.project.timezone))) {
    return { ok: false, reason: "changed" };
  }
  const choice = allow ? "given" : before === "given" || before === "withdrawn" ? "withdrawn" : "declined";
  if (choice === before) return { ok: true };

  // A withdrawal is recorded against the wording they had said yes to.
  const agreedTo = choice === "withdrawn"
    ? await db.consentRecord.findFirst({
        where: { projectId, participantEmail: consentEmail(email), purpose: "recording", choice: "given" },
        orderBy: { createdAt: "desc" }, select: { text: true },
      })
    : null;
  const text = agreedTo?.text ?? (await currentText(projectId, "recording"));
  if (!text) return { ok: false, reason: "changed" };
  if (allow && text.id !== textId) return { ok: false, reason: "wording_changed" };

  const saved = await db.$transaction(async (tx) => {
    // Nothing changes if they pressed twice, or the session was just moved or cancelled.
    const { count } = await tx.booking.updateMany({
      where: { id: bookingId, recordingChoice: before, status: { in: ["confirmed", "completed"] } },
      data: { recordingChoice: choice },
    });
    if (count === 0) return false;
    await saveRecords(tx, { projectId, bookingId, name, email, source: "booking_page" },
      [{ textId: text.id, purpose: "recording", version: text.version, choice }]);
    return true;
  });
  if (!saved) return { ok: false, reason: "changed" };

  await recordAudit({
    action: "recording_permission_changed", actorType: "participant", actorLabel: name, entityType: "Booking", entityId: bookingId,
    projectId, beforeState: { recordingChoice: before }, afterState: { recordingChoice: choice, version: text.version },
  });
  const switchedOff = await syncRecording(bookingId);
  if (choice === "withdrawn") await sendWithdrawnEmails(bookingId, switchedOff);
  return { ok: true };
}
