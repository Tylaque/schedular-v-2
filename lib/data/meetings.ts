// Meeting provisioning orchestration.
//
// A Teams session is one calendar invite in the project owner's calendar, which
// contains the Teams link. Older bookings may also have a separate Teams meeting
// (teamsMeetingId) with a different link; it is removed when they are next
// changed, so one link is left. Zoom follows the project's
// meetingPlatformPreference:
//
//   teams → Teams only (no Zoom attempt).
//   zoom  → Zoom only. If the pool is full or the Zoom API fails, the booking
//           keeps platform "zoom" with zoomProvisionStatus "failed" and the
//           owner is emailed (category zoom_pool_full_no_fallback). No Teams
//           fallback.
//   auto  → Zoom first. If the pool is full or the Zoom API fails, fall back to
//           Teams (category zoom_fallback_to_teams email + audit).
//
// An audit event is recorded on every fallback outcome.

import { Resend } from "resend";
import { getEmailLogo } from "@/lib/data/project-logo";
import { renderWithLogo } from "@/lib/email-logo";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/data/audit";
import { getActiveTemplate, renderTemplate } from "@/lib/data/templates";
import { logNotification } from "@/lib/data/notifications";
import { stripHtml } from "@/lib/html-to-text";
import { getEmailFrom, getEmailReplyTo } from "@/lib/email-config";
import {
  createInvite, createSeparateMeeting, deleteInvite, deleteSeparateMeeting, updateInvite,
  type BookingMeetingInfo, type GraphFailure,
} from "@/lib/graph/client";
import { unlinkedName } from "@/lib/participant-name";
import { hidesInterviewer } from "@/lib/data/session-types";
import { createZoomMeeting, deleteZoomMeeting, updateZoomMeetingTime, zoomPoolConfigured } from "@/lib/zoom/client";
import { claimZoomAccountForBooking, bookingToUtcISO } from "@/lib/data/zoom";
import { mayRecord, syncRecording } from "@/lib/data/recording";
import { sessionFields } from "@/lib/session-email";
import { ownZone } from "@/lib/timezone";
import { log } from "@/lib/log";
import { sendIntegrationFailureAlert } from "@/lib/data/monitoring-alerts";
import { signManageAdminToken } from "@/lib/manage-token";
import type { ZoomAccount } from "@prisma/client";


export type ZoomFallbackReason = "zoom_pool_full_no_fallback" | "zoom_provision_failed";

type ProjectForProvision = {
  id: string;
  slug: string;
  ownerId: string | null;
  name: string;
  company: string;
  timezone: string;
  durationMinutes: number;
  meetingPlatformPreference: "zoom" | "teams" | "auto";
};

type BookingForProvision = {
  id: string;
  projectId: string;
  participantName: string;
  participantEmail: string;
  adminId: string;
  dateKey: string;
  time: string;
  meetingPlatform: "zoom" | "teams" | null;
  zoomAccountId: string | null;
};

function zoomFallbackEmailCategory(reason: ZoomFallbackReason, fellBackToTeams: boolean): "zoom_fallback_to_teams" | "zoom_pool_full_no_fallback" {
  return fellBackToTeams ? "zoom_fallback_to_teams" : "zoom_pool_full_no_fallback";
}

async function notifyOwnerAndAudit(input: {
  project: ProjectForProvision;
  booking: BookingForProvision;
  reason: ZoomFallbackReason;
  fellBackToTeams: boolean;
  detail: Record<string, string>;
}) {
  recordAudit({
    action: input.fellBackToTeams ? "zoom_fallback_to_teams" : input.reason,
    actorType: "system",
    actorLabel: "Meeting Provisioner",
    entityType: "Booking",
    entityId: input.booking.id,
    projectId: input.project.id,
    afterState: {
      participantName: input.booking.participantName,
      participantEmail: input.booking.participantEmail,
      dateKey: input.booking.dateKey,
      time: input.booking.time,
      reason: input.reason,
      ...input.detail,
    },
  }).catch(() => {});

  try {
    const owner = await db.admin.findUnique({
      where: { id: input.project.ownerId! },
      select: { email: true, name: true, timezone: true },
    });
    if (!owner?.email) return;

    const category = zoomFallbackEmailCategory(input.reason, input.fellBackToTeams);
    const template = await getActiveTemplate(category, input.project.id);
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";

    const ctx = {
      participant_name: input.booking.participantName,
      admin_name: owner.name ?? "",
      project_name: input.project.name,
      company_name: input.project.company,
      ...sessionFields(input.booking, input.project.timezone, ownZone(owner.timezone, input.project.timezone)),
      meeting_link: "No meeting link available yet — details will follow",
      booking_link: `${baseUrl}/book/${input.project.slug}`,
      manage_booking_link: `${baseUrl}/manage/${input.booking.id}?token=${encodeURIComponent(signManageAdminToken(input.booking.id, owner.email))}`,
      company_logo: "",
      meeting_platform_label: input.fellBackToTeams ? "Microsoft Teams" : "Zoom",
      no_meeting_link: "true",
    };

    const rendered = renderWithLogo(template, ctx, await getEmailLogo(input.project.id));
    const resendApiKey = process.env.RESEND_API_KEY ?? "";
    if (!resendApiKey) {
      await logNotification({
        templateId: template.id,
        category,
        projectId: input.project.id,
        recipientEmail: owner.email,
        recipientRole: "super_admin",
        subject: rendered.subject,
        renderedBody: rendered.bodyHtml,
        status: "failed",
      });
      return;
    }
    const resend = new Resend(resendApiKey);
    try {
      const result = await resend.emails.send({
        from: getEmailFrom(),
        replyTo: getEmailReplyTo(),
        to: owner.email,
        subject: rendered.subject,
        html: rendered.bodyHtml,
        text: stripHtml(rendered.bodyHtml),
      });
      if (result.error || !result.data?.id) {
        throw new Error(result.error?.message ?? "Resend did not return an email id");
      }
      await logNotification({
        templateId: template.id,
        category,
        projectId: input.project.id,
        recipientEmail: owner.email,
        recipientRole: "super_admin",
        subject: rendered.subject,
        renderedBody: rendered.bodyHtml,
        status: "sent",
      });
    } catch (sendErr) {
      await logNotification({
        templateId: template.id,
        category,
        projectId: input.project.id,
        recipientEmail: owner.email,
        recipientRole: "super_admin",
        subject: rendered.subject,
        renderedBody: rendered.bodyHtml,
        status: "failed",
      }).catch(() => {});
    }
  } catch (err) {
    log("error", "zoom", "Failed to send Zoom fallback owner notification", {
      projectId: input.project.id,
      bookingId: input.booking.id,
      reason: input.reason,
      error: String(err),
    });
  }
}

async function inviteInfo(
  project: { timezone: string; durationMinutes: number },
  booking: { id: string; participantName: string; participantEmail: string; adminId: string; dateKey: string; time: string },
): Promise<BookingMeetingInfo> {
  return {
    participantName: unlinkedName(booking.participantName),
    participantEmail: booking.participantEmail,
    adminId: booking.adminId,
    dateKey: booking.dateKey,
    time: booking.time,
    timezone: project.timezone,
    durationMinutes: project.durationMinutes,
    hideInterviewer: await hidesInterviewer(booking.id),
  };
}

async function createTeamsMeeting(
  ownerId: string,
  info: BookingMeetingInfo,
): Promise<{ calendarEventId?: string; teamsMeetingId?: string; joinUrl?: string } | GraphFailure> {
  const invite = await createInvite(ownerId, info);
  if (!("error" in invite)) return invite;
  // Some accounts can host Teams meetings but have no calendar. A link without
  // an invite is better than no link.
  const separate = await createSeparateMeeting(ownerId, info);
  return "error" in separate ? invite : separate;
}

async function provisionTeamsMeeting(
  project: ProjectForProvision,
  booking: BookingForProvision,
  zoomFallbackReason?: ZoomFallbackReason
) {
  const result = await createTeamsMeeting(project.ownerId!, await inviteInfo(project, booking));

  if ("error" in result) {
    const statusMap = {
      personal: "failed_personal_account" as const,
      insufficient_permissions: "failed_insufficient_permissions" as const,
      not_found: "failed_unknown" as const,
      unknown: "failed_unknown" as const,
    };
    log("error", "teams", "Teams provisioning failed", {
      projectId: project.id,
      bookingId: booking.id,
      error: result.error,
      detail: result.detail,
      teamsProvisionStatus: statusMap[result.error],
    });
    await db.booking.update({
      where: { id: booking.id },
      data: {
        meetingPlatform: "teams",
        teamsProvisionStatus: statusMap[result.error],
        teamsErrorDetail: result.detail ?? result.error,
        ...(zoomFallbackReason ? { meetingFallbackReason: zoomFallbackReason } : {}),
      },
    });
    if (zoomFallbackReason) {
      await notifyOwnerAndAudit({
        project,
        booking,
        reason: zoomFallbackReason,
        fellBackToTeams: true,
        detail: { teamsProvisionStatus: statusMap[result.error] },
      });
      sendIntegrationFailureAlert({
        projectId: project.id,
        bookingId: booking.id,
        failureType: "teams_failed_after_zoom_fallback",
        detail: `Teams fallback failed after ${zoomFallbackReason}: ${result.error}${result.detail ? ` — ${result.detail}` : ""}`,
      }).catch(() => {});
    } else {
      sendIntegrationFailureAlert({
        projectId: project.id,
        bookingId: booking.id,
        failureType: "teams_provision_failed",
        detail: `Teams error: ${result.error}${result.detail ? ` — ${result.detail}` : ""}`,
      }).catch(() => {});
    }
    return;
  }

  await db.booking.update({
    where: { id: booking.id },
    data: {
      meetingPlatform: "teams",
      teamsMeetingId: result.teamsMeetingId,
      calendarEventId: result.calendarEventId,
      teamsJoinUrl: result.joinUrl,
      teamsProvisionStatus: "provisioned",
      ...(zoomFallbackReason ? { meetingFallbackReason: zoomFallbackReason } : {}),
    },
  });
  if (!result.joinUrl) {
    sendIntegrationFailureAlert({
      projectId: project.id,
      bookingId: booking.id,
      failureType: "teams_provision_failed",
      detail: "The calendar invite was sent, but Microsoft did not give us its Teams link.",
    }).catch(() => {});
  }

  if (zoomFallbackReason) {
    await notifyOwnerAndAudit({
      project,
      booking,
      reason: zoomFallbackReason,
      fellBackToTeams: true,
      detail: { teamsProvisionStatus: "provisioned" },
    });
  }
}

async function markZoomFailed(
  project: ProjectForProvision,
  booking: BookingForProvision,
  reason: ZoomFallbackReason,
  detail: string
) {
  await db.booking.update({
    where: { id: booking.id },
    data: {
      meetingPlatform: "zoom",
      zoomProvisionStatus: "failed",
      zoomErrorDetail: detail,
      meetingFallbackReason: reason,
    },
  });
  await notifyOwnerAndAudit({
    project,
    booking,
    reason,
    fellBackToTeams: false,
    detail: { zoomErrorDetail: detail },
  });
  sendIntegrationFailureAlert({
    projectId: project.id,
    bookingId: booking.id,
    failureType: "zoom_failed_no_fallback",
    detail: `Zoom failed (${reason}): ${detail}`,
  }).catch(() => {});
}

/**
 * Full provisioning pipeline for a booking. Called fire-and-forget after
 * booking creation; also the single entry point for tests.
 */
export async function provisionMeeting(projectId: string, bookingId: string): Promise<void> {
  await createMeeting(projectId, bookingId);
  await settleMeeting(projectId, bookingId);
  // They may have answered while it was being made, or joined a session that was being recorded.
  await syncRecording(bookingId);
}

/**
 * A booking can be cancelled or moved while Microsoft or Zoom is still replying.
 * Removes what was just made for it, and gives the booking it moved to its own.
 */
async function settleMeeting(projectId: string, bookingId: string): Promise<void> {
  const ids = { calendarEventId: true, teamsMeetingId: true, zoomMeetingId: true };
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { status: true, ...ids, rescheduledTo: { select: { id: true, meetingPlatform: true, ...ids } } },
  });
  if (booking?.status !== "cancelled" && booking?.status !== "rescheduled") return;
  const next = booking.rescheduledTo;
  await removeMeeting(projectId, bookingId, next ?? undefined);
  if (next && !next.meetingPlatform) await provisionMeeting(projectId, next.id);
}

async function createMeeting(projectId: string, bookingId: string): Promise<void> {
  const [project, booking] = await Promise.all([
    db.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        slug: true,
        ownerId: true,
        name: true,
        company: true,
        timezone: true,
        durationMinutes: true,
        bufferMinutes: true,
        meetingPlatformPreference: true,
      },
    }),
    db.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        projectId: true,
        participantName: true,
        participantEmail: true,
        adminId: true,
        dateKey: true,
        time: true,
        meetingPlatform: true,
        zoomAccountId: true,
        status: true,
      },
    }),
  ]);
  if (!project?.ownerId || booking?.status !== "confirmed") return;
  if (booking.meetingPlatform) return; // already provisioned

  const pref = project.meetingPlatformPreference;

  if (pref === "teams") {
    await provisionTeamsMeeting(project, booking);
    return;
  }

  const claim = await claimZoomAccountForBooking({
    bookingId: booking.id,
    dateKey: booking.dateKey,
    time: booking.time,
    timezone: project.timezone,
    durationMinutes: project.durationMinutes,
    bufferMinutes: project.bufferMinutes,
  });

  if (claim.ok) {
    const start = bookingToUtcISO(booking.dateKey, booking.time, project.timezone);
    const record = await mayRecord(booking.id);
    const created = await createZoomMeeting({
      record,
      zoomUserId: claim.account.zoomUserId,
      topic: `Booking: ${unlinkedName(booking.participantName)}`,
      startTime: start,
      durationMinutes: project.durationMinutes,
    });
    if (created.ok) {
      await db.booking.update({
        where: { id: booking.id },
        data: {
          meetingPlatform: "zoom",
          zoomMeetingId: created.meeting.id,
          zoomJoinUrl: created.meeting.joinUrl,
          zoomProvisionStatus: "provisioned",
          zoomAutoRecord: record,
          zoomErrorDetail: null,
          meetingFallbackReason: null,
        },
      });
      return;
    }

    // Account was claimed but the Zoom API failed — release the claim so the
    // account is not wasted, then fall back (auto) or fail (zoom).
    await db.booking.update({ where: { id: booking.id }, data: { zoomAccountId: null } });
    const reason: ZoomFallbackReason = "zoom_provision_failed";
    if (pref === "auto") {
      await provisionTeamsMeeting(project, booking, reason);
    } else {
      await markZoomFailed(
        project,
        booking,
        reason,
        created.error === "auth_failed"
          ? "Zoom Server-to-Server auth failed — check ZOOM_CLIENT_SECRET / app scopes."
          : created.detail ?? "Zoom API error"
      );
    }
    return;
  }

  if (claim.reason === "pool_full") {
    if (pref === "auto") {
      await provisionTeamsMeeting(project, booking, "zoom_pool_full_no_fallback");
    } else {
      await markZoomFailed(project, booking, "zoom_pool_full_no_fallback", "No free Zoom account for this slot.");
    }
    return;
  }

  const reason: ZoomFallbackReason = "zoom_provision_failed";
  if (pref === "auto") {
    await provisionTeamsMeeting(project, booking, reason);
  } else {
    await markZoomFailed(project, booking, reason, claim.detail ?? "Zoom account claim failed");
  }
}

/**
 * Whose calendar an invite may be in: the owner's now, then any earlier owner's.
 * An invite stays in the calendar of whoever owned the project when it was sent.
 */
async function possibleOwners(projectId: string, ownerId: string): Promise<string[]> {
  const changes = await db.auditLog.findMany({
    where: { projectId, action: "project_updated" },
    orderBy: { createdAt: "desc" },
    select: { beforeState: true },
  });
  const earlier = changes.map((c) => (c.beforeState as { ownerId?: unknown } | null)?.ownerId);
  return [...new Set([ownerId, ...earlier.filter((id): id is string => typeof id === "string" && id !== "")])];
}

/** Tries each owner until one succeeds. "not_found" means it is in none of their calendars. */
async function asOwner<T extends object>(owners: string[], run: (ownerId: string) => Promise<T | GraphFailure>): Promise<T | GraphFailure> {
  let failure: GraphFailure = { error: "not_found" };
  for (const ownerId of owners) {
    const result = await run(ownerId);
    if (!("error" in result)) return result;
    if (failure.error === "not_found") failure = result as GraphFailure;
  }
  return failure;
}

const reason = (failure: GraphFailure) => failure.detail ?? failure.error;

type MeetingIds = { calendarEventId: string | null; teamsMeetingId: string | null; zoomMeetingId: string | null };

/**
 * Removes a booking's invite and meeting. Anything also used by `keep`, the
 * booking it was moved to, is left alone. What was removed is cleared from the
 * booking, so an invite still recorded on a cancelled booking was left behind.
 */
export async function removeMeeting(projectId: string, bookingId: string, keep?: MeetingIds): Promise<void> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
  if (!project?.ownerId) return;
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { calendarEventId: true, teamsMeetingId: true, zoomMeetingId: true },
  });
  if (!booking) return;
  const { calendarEventId, teamsMeetingId, zoomMeetingId } = booking;
  const problems: string[] = [];
  const owners = calendarEventId || teamsMeetingId ? await possibleOwners(projectId, project.ownerId) : [];

  if (calendarEventId && calendarEventId !== keep?.calendarEventId) {
    const result = await asOwner(owners, (id) => deleteInvite(id, calendarEventId));
    if (!("error" in result)) {
      await db.booking.update({ where: { id: bookingId }, data: { calendarEventId: null } });
    } else if (result.error === "not_found") {
      problems.push("The calendar invite wasn't in the project owner's calendar. It may already be deleted. If someone else owned this project before, ask them to check their calendar.");
    } else {
      problems.push(`The calendar invite could not be removed, so please delete it from the project owner's calendar. Microsoft said: ${reason(result)}`);
    }
  }

  if (teamsMeetingId && teamsMeetingId !== keep?.teamsMeetingId) {
    const result = await asOwner(owners, (id) => deleteSeparateMeeting(id, teamsMeetingId));
    if (!("error" in result) || result.error === "not_found") {
      await db.booking.update({ where: { id: bookingId }, data: { teamsMeetingId: null } });
    } else {
      problems.push(`The Teams meeting could not be removed. Microsoft said: ${reason(result)}`);
    }
  }

  if (problems.length > 0) {
    log("error", "teams", "Failed to remove Teams meeting", { bookingId, calendarEventId, teamsMeetingId, problems });
    sendIntegrationFailureAlert({
      projectId,
      bookingId,
      failureType: "meeting_delete_failed",
      detail: problems.join(" "),
    }).catch(() => {});
  }

  if (zoomMeetingId && zoomMeetingId !== keep?.zoomMeetingId) {
    try {
      if (zoomPoolConfigured()) {
        await deleteZoomMeeting(zoomMeetingId);
      }
    } catch (err) {
      log("error", "zoom", "Failed to delete Zoom meeting", { bookingId, zoomMeetingId, error: String(err) });
    }
  }
}

/**
 * Brings the meeting in line with the booking after it moves or changes
 * interviewer. A moved booking carries the original meeting ids (see
 * rescheduleBookingTime), so the same meeting is updated in place.
 *
 * Returns the join link if it is not the one people were given before, which
 * can happen with older Teams bookings: those had one link in the invite and
 * another in the emails. The link in the invite is the one that is kept.
 */
export async function updateMeeting(projectId: string, bookingId: string): Promise<{ newLink?: string }> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, timezone: true, durationMinutes: true },
  });
  if (!project?.ownerId) return {};
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      adminId: true,
      participantName: true,
      participantEmail: true,
      dateKey: true,
      time: true,
      calendarEventId: true,
      teamsMeetingId: true,
      teamsJoinUrl: true,
      zoomMeetingId: true,
      meetingPlatform: true,
    },
  });
  if (!booking) return {};

  if (booking.meetingPlatform === "zoom" && booking.zoomMeetingId) {
    try {
      if (zoomPoolConfigured()) {
        await updateZoomMeetingTime(
          booking.zoomMeetingId,
          bookingToUtcISO(booking.dateKey, booking.time, project.timezone),
          project.durationMinutes
        );
      }
    } catch (err) {
      log("error", "zoom", "Failed to update Zoom meeting time", {
        bookingId,
        zoomMeetingId: booking.zoomMeetingId,
        error: String(err),
      });
    }
    await syncRecording(bookingId);
    return {};
  }
  if (booking.meetingPlatform !== "teams") return {};

  const alertOwner = (detail: string) => {
    log("error", "teams", "Teams invite needs checking", { bookingId, calendarEventId: booking.calendarEventId, detail });
    sendIntegrationFailureAlert({ projectId, bookingId, failureType: "meeting_update_failed", detail }).catch(() => {});
  };

  const ownerId = project.ownerId;
  const info = await inviteInfo(project, booking);
  const owners = await possibleOwners(projectId, ownerId);
  const eventId = booking.calendarEventId;
  let result: { calendarEventId?: string; joinUrl?: string } | GraphFailure = eventId
    ? await asOwner(owners, (id) => updateInvite(id, eventId, info))
    : { error: "not_found" };

  if ("error" in result && result.error === "not_found") {
    // There is no invite to change, so send one, unless the booking has just
    // been cancelled and its invite removed.
    const current = await db.booking.findUnique({ where: { id: bookingId }, select: { status: true } });
    if (current?.status !== "confirmed") return {};
    result = await createInvite(ownerId, info);
    if (eventId && !("error" in result)) {
      alertOwner("The old calendar invite wasn't in the project owner's calendar, so a new one was sent. If the old one is still in someone's calendar, please delete it.");
    }
  }
  if ("error" in result) {
    alertOwner(`The calendar invite could not be updated, so it may be missing or show an old time or interviewer. Microsoft said: ${reason(result)}`);
    return {};
  }

  const { joinUrl } = result;
  await db.booking.update({
    where: { id: bookingId },
    data: {
      ...(result.calendarEventId ? { calendarEventId: result.calendarEventId } : {}),
      ...(joinUrl ? { teamsJoinUrl: joinUrl } : {}),
      teamsProvisionStatus: "provisioned",
      teamsErrorDetail: null,
    },
  });

  // Everyone now has the invite's link, so the separate meeting isn't needed.
  const { teamsMeetingId } = booking;
  if (joinUrl && teamsMeetingId) {
    const removed = await asOwner(owners, (id) => deleteSeparateMeeting(id, teamsMeetingId));
    if (!("error" in removed) || removed.error === "not_found") {
      await db.booking.update({ where: { id: bookingId }, data: { teamsMeetingId: null } });
    } else {
      log("error", "teams", "Failed to remove the separate Teams meeting", { bookingId, teamsMeetingId, error: reason(removed) });
    }
  }

  await settleMeeting(projectId, bookingId);
  return joinUrl && joinUrl !== booking.teamsJoinUrl ? { newLink: joinUrl } : {};
}
