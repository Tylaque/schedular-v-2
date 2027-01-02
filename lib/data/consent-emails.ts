import { Resend } from "resend";
import { getEmailLogo } from "@/lib/data/project-logo";
import { addLogo } from "@/lib/email-logo";
import { db } from "@/lib/db";
import { DEMO_PROJECT_ID, isDemoProjectId } from "@/lib/demo";
import { currentText, getSessionConsent } from "@/lib/data/consent";
import { TERMS_PENDING, ZOOM_STILL_ON } from "@/lib/consent";
import { logNotification } from "@/lib/data/notifications";
import { getEmailFrom, getEmailReplyTo } from "@/lib/email-config";
import { stripHtml } from "@/lib/html-to-text";
import { unlinkedName } from "@/lib/participant-name";
import { sessionFields } from "@/lib/session-email";
import { hoursUntilSession } from "@/lib/slotHelpers";
import { escapeHtml } from "@/lib/template-utils";
import { ownZone } from "@/lib/timezone";
import type { EmailAudience } from "@prisma/client";

const baseUrl = () => process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
const p = (html: string) => `<p style="margin:0 0 16px;">${html}</p>`;

async function send(email: {
  to: string; role: EmailAudience; category: "terms_reminder" | "recording_withdrawn"; projectId: string; subject: string; paragraphs: string[];
}): Promise<boolean> {
  const subject = email.subject.replace(/[\r\n]+/g, " ");
  const html = addLogo(
    `<div style="font-family:sans-serif;max-width:600px;margin:0 auto">${email.paragraphs.map(p).join("\n")}</div>`, await getEmailLogo(email.projectId));
  let sent = false;
  try {
    const result = await new Resend(process.env.RESEND_API_KEY ?? "").emails.send({
      from: getEmailFrom(), replyTo: getEmailReplyTo(), to: email.to, subject, html, text: stripHtml(html),
    });
    if (result.error || !result.data?.id) throw new Error(result.error?.message ?? "Resend did not return an email id");
    sent = true;
  } catch (err) {
    console.error(`[consent] Could not send ${email.category}:`, err);
  }
  await logNotification({
    category: email.category, projectId: email.projectId, recipientEmail: email.to, recipientRole: email.role,
    subject, renderedBody: html, status: sent ? "sent" : "failed",
  }).catch((err) => console.error("[consent] Could not log an email:", err));
  return sent;
}

/**
 * What a booking email adds: the coach sees whether to record and whether the
 * terms are agreed; someone booked by the team is asked to answer for themselves.
 */
export async function bookingEmailNotes(
  bookingId: string, category: "booking_confirmation" | "reschedule_notice",
): Promise<{ participant?: string; staff?: string }> {
  const [consent, booking] = await Promise.all([
    getSessionConsent([bookingId]).then((all) => all.get(bookingId)),
    db.booking.findUnique({
      where: { id: bookingId }, select: { projectId: true, recordingChoice: true, project: { select: { recordingPermission: true } } },
    }),
  ]);
  if (!consent || !booking) return {};
  const terms = consent.terms === "pending" ? await currentText(booking.projectId, "terms") : null;
  const askRecording = booking.project.recordingPermission && booking.recordingChoice === null
    && (terms !== null || category === "booking_confirmation");
  const asks = [
    terms && `agree to the ${escapeHtml(terms.title)}`,
    askRecording && "tell us if this session can be recorded",
  ].filter(Boolean).join(" and ");
  const open = `<a href="${baseUrl()}/manage/${bookingId}" style="color:#4338CA;font-weight:600;">open your booking</a>`;
  return {
    participant: asks ? `<p style="margin:16px 0;"><strong>One more step:</strong> please ${open} to ${asks}.</p>` : undefined,
    staff: `<p style="margin:16px 0;"><strong>${consent.canRecord ? "You can record this session" : "Do not record"}</strong> (${consent.recording}).${
      consent.zoomStillOn ? ` ${ZOOM_STILL_ON}` : ""}${terms ? `<br /><strong>${TERMS_PENDING}.</strong> We've asked them by email.` : ""}</p>`,
  };
}

/** Tells the coach and the project owner that someone has withdrawn permission. */
export async function sendWithdrawnEmails(bookingId: string, zoomIsOff: boolean): Promise<void> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      projectId: true, participantName: true, dateKey: true, time: true, meetingPlatform: true,
      admin: { select: { name: true, email: true, role: true, timezone: true } },
      project: {
        select: {
          name: true, timezone: true, durationMinutes: true, owner: { select: { name: true, email: true, role: true, timezone: true } },
        },
      },
    },
  });
  if (!booking || isDemoProjectId(booking.projectId)) return;
  const { project, admin } = booking;
  const name = unlinkedName(booking.participantName);
  const over = hoursUntilSession(booking.dateKey, booking.time, project.timezone) + project.durationMinutes / 60 < 0;

  const people = [admin, project.owner].filter((x) => x !== null);
  for (const person of people.filter((x, i) => people.findIndex((y) => y.email === x.email) === i)) {
    const when = sessionFields(booking, project.timezone, ownZone(person.timezone, project.timezone));
    await send({
      to: person.email, role: person.role === "admin" ? "admin" : "super_admin", category: "recording_withdrawn", projectId: booking.projectId,
      subject: `Do not record: ${name}, ${when.session_date} at ${when.session_time}`,
      paragraphs: [
        `Hi ${escapeHtml(person.name)},`,
        `<strong>${escapeHtml(name)} has withdrawn permission to record their session.</strong>`,
        `${escapeHtml(project.name)}<br />${when.session_date} at ${when.session_time} ${when.time_zone}`,
        over
          ? "This session has already taken place."
          : booking.meetingPlatform !== "zoom"
            ? "Please don't record this session. If a recording is running now, please stop it."
            : zoomIsOff
              ? "We've switched off Zoom's automatic recording for this session. Please don't start one yourself. If a recording is running now, please stop it."
              : "<strong>We couldn't switch off Zoom's automatic recording.</strong> Please stop the recording as soon as the session starts.",
        "Any recording that has already been made has not been deleted. Please don't use or share it until you've agreed with the project owner what should happen to it.",
      ],
    });
  }
}

const HOUR = 3600000;

/**
 * One reminder for people a team member booked for, who haven't agreed to the
 * terms. It goes a day after the booking was made, or sooner if the session is
 * within a day.
 */
export async function sendTermsReminders(): Promise<number> {
  const now = Date.now();
  const bookings = await db.booking.findMany({
    where: {
      status: "confirmed", termsPending: true, termsRemindedAt: null, createdAt: { lte: new Date(now - HOUR) },
      projectId: { not: DEMO_PROJECT_ID }, project: { deletedAt: null, termsRequired: true },
    },
    select: {
      id: true, projectId: true, participantName: true, participantEmail: true, participantTimezone: true, dateKey: true, time: true,
      createdAt: true, recordingChoice: true, project: { select: { name: true, company: true, timezone: true, recordingPermission: true } },
    },
  });
  let sent = 0;
  for (const booking of bookings) {
    const { project } = booking;
    const hours = hoursUntilSession(booking.dateKey, booking.time, project.timezone);
    if (!(hours > 0) || (hours > 24 && booking.createdAt.getTime() > now - 24 * HOUR)) continue;
    const terms = await currentText(booking.projectId, "terms");
    if (!terms) continue;
    // Claimed before sending, so two jobs, or a later move, can't send a second one.
    const { count } = await db.booking.updateMany({
      where: { id: booking.id, status: "confirmed", termsPending: true, termsRemindedAt: null }, data: { termsRemindedAt: new Date() },
    });
    if (count === 0) continue;
    const when = sessionFields(booking, project.timezone, ownZone(booking.participantTimezone, project.timezone));
    const ok = await send({
      to: booking.participantEmail, role: "participant", category: "terms_reminder", projectId: booking.projectId,
      subject: `Before your session: please agree to the ${terms.title}`,
      paragraphs: [
        `Hi ${escapeHtml(unlinkedName(booking.participantName))},`,
        `Your session is booked: ${escapeHtml(project.name)}, ${when.session_date} at ${when.session_time} ${when.time_zone}.`,
        `Before it starts, please read and agree to the ${escapeHtml(terms.title)}${project.recordingPermission && booking.recordingChoice === null ? ", and tell us if the session can be recorded" : ""}. It only takes a minute.`,
        `<a href="${baseUrl()}/manage/${booking.id}" style="background:#4338CA;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">Open your booking</a>`,
        escapeHtml(project.company),
      ],
    });
    if (ok) sent++;
  }
  return sent;
}
