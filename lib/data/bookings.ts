import { db, isSerializationConflict } from "@/lib/db";
import { getEmailLogo } from "@/lib/data/project-logo";
import { renderWithLogo } from "@/lib/email-logo";
import { recordAudit } from "@/lib/data/audit";
import { offerNextWaitlistEntry, rescindOffersForSlot } from "@/lib/data/waitlist";
import { getActiveTemplate, getActiveTemplateByAudience, renderTemplate } from "@/lib/data/templates";
import { logNotification } from "@/lib/data/notifications";
import { provisionMeeting, removeMeeting, updateMeeting } from "@/lib/data/meetings";
import { hidesInterviewer } from "@/lib/data/session-types";
import { isAdminAvailableForSlot } from "@/lib/data/availability-ranges";
import { bookingRefusal, lockLiveProject } from "@/lib/data/project-deletion";
import { canParticipantReschedule } from "@/lib/project-booking";
import { isAdminCertifiedForProject } from "@/lib/data/certifications";
import { busyWindow, datesAround, overlapsAny, windowFrom } from "@/lib/time-windows";
import { hoursUntilSession } from "@/lib/slotHelpers";
import { isValidTimeZone, localTimeExists, ownZone, sessionStartMs } from "@/lib/timezone";
import { HIDDEN_INTERVIEWER, sessionFields } from "@/lib/session-email";
import { signManageAdminToken } from "@/lib/manage-token";
import { DEMO_PROJECT_ID, demoLimitReached, isDemoProjectId } from "@/lib/demo";
import { addParagraph, joinParagraph, renderDemoVisitorEmail } from "@/lib/email-extras";
import { escapeHtml } from "@/lib/template-utils";
import { isValidParticipant } from "@/lib/participant-name";
import { inboxOf } from "@/lib/rate-limit";
import { checkAnswers, saveRecords } from "@/lib/data/consent";
import { bookingEmailNotes } from "@/lib/data/consent-emails";
import type { ConsentAnswers, ConsentRefusal } from "@/lib/consent";
import { Resend } from "resend";
import { stripHtml } from "@/lib/html-to-text";
import { getEmailFrom, getEmailReplyTo } from "@/lib/email-config";
import type { EmailAudience, Prisma } from "@prisma/client";

const LOCK_ATTEMPTS = 20;
const LOCK_BACKOFF_MS = 50;

// Bounded non-blocking advisory-lock acquire. The old `pg_advisory_xact_lock`
// parked a pooled connection for every writer queued behind the slot lock, so a
// burst larger than the pool starved it and every excess caller failed with
// P2028. `pg_try_advisory_xact_lock` never blocks: per attempt the hold is a
// single fast query, and the retry loop keeps "queue and eventually win"
// semantics for the common case (a competitor's transaction is short), then
// fails fast with "busy" instead of holding a connection for an unbounded
// wait. The lock is xact-scoped either way, so release-at-commit semantics and
// the exactly-one-writer guarantee are unchanged.
async function acquireAdvisoryLock(tx: Prisma.TransactionClient, key: string): Promise<boolean> {
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    const rows = await tx.$queryRaw<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${key})) AS acquired`;
    if (rows[0]?.acquired) return true;
    if (attempt < LOCK_ATTEMPTS - 1) {
      await new Promise((r) => setTimeout(r, LOCK_BACKOFF_MS));
    }
  }
  return false;
}

/**
 * Cross-project conflict check: returns true if the admin already has a
 * confirmed booking that overlaps in real time with the proposed slot, across
 * ALL projects (not just the current one), whatever timezone each one uses.
 *
 * Each existing booking's own project duration+buffer is used for the
 * overlap window — not the new project's rules.
 */
export async function hasSchedulingConflict(
  adminId: string,
  dateKey: string,
  time: string,
  project: { timezone: string; durationMinutes: number; bufferMinutes: number },
  excludeBookingId?: string,
  tx?: Prisma.TransactionClient
): Promise<boolean> {
  const client = tx ?? db;

  const existingBookings = await client.booking.findMany({
    where: {
      adminId,
      dateKey: datesAround(dateKey),
      status: "confirmed",
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
    },
    select: {
      dateKey: true,
      time: true,
      project: { select: { timezone: true, durationMinutes: true, bufferMinutes: true } },
    },
  });

  return overlapsAny(existingBookings.map(busyWindow), busyWindow({ dateKey, time, project }));
}

type AdminInfo = { id: string; name: string; initials: string };


type BookingNotificationInput = {
  id: string;
  projectId: string;
  participantName: string;
  participantEmail: string;
  dateKey: string;
  time: string;
  adminId: string;
};

type BookingNotificationCategory = "booking_confirmation" | "cancellation_notice" | "reschedule_notice";

function recipientRoleFor(admin: { role: string }): EmailAudience {
  return admin.role === "admin" ? "admin" : "super_admin";
}

/**
 * Sends a booking-related notification to the participant, the assigned admin,
 * and the project owner. The participant always receives it; the assigned
 * admin always receives it (they run the session); the project owner receives
 * it only when their own notifyOnBooking preference is enabled, and never as a
 * separate copy when they are also the assigned admin.
 *
 * Sends a real email via Resend and writes one NotificationLog row per
 * recipient with the actual recipientEmail/recipientRole. Send failures are
 * logged with status "failed" and never throw into the booking transaction.
 */
async function sendNotification(
  category: BookingNotificationCategory,
  booking: BookingNotificationInput,
  extraCtx?: Record<string, string>,
  previous?: { dateKey: string; time: string },
) {
  console.log(`[notify] ENTRY category=${category} bookingId=${booking.id} projectId=${booking.projectId}`);
  try {
    const [project, admin] = await Promise.all([
      db.project.findFirst({
        where: { id: booking.projectId, deletedAt: null },
        select: { id: true, slug: true, name: true, company: true, timezone: true, ownerId: true, meetingPlatformPreference: true },
      }),
      db.admin.findUnique({
        where: { id: booking.adminId },
        select: { id: true, name: true, email: true, role: true, timezone: true },
      }),
    ]);
    if (!project) { console.log(`[notify] ABORT project not found for projectId=${booking.projectId}`); return; }

    const template = await getActiveTemplate(category, booking.projectId);
    console.log(`[notify] template=${template?.id ?? "NULL"} category=${category} projectId=${booking.projectId}`);
    if (!template) { console.log(`[notify] ABORT no active template for category=${category} projectId=${booking.projectId}`); return; }

    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";

    const hideInterviewer = await hidesInterviewer(booking.id);

    let meetingPlatformLabel = "";
    let zoomAccountLabel = "";
    let zoomAccountEmail = "";
    let hasZoomAccount = false;
    let participantTimezone: string | null = null;
    try {
      const bookingRecord = await db.booking.findUnique({
        where: { id: booking.id },
        select: {
          meetingPlatform: true,
          zoomAccountId: true,
          participantTimezone: true,
          zoomAccount: { select: { label: true, zoomEmail: true } },
        },
      });
      participantTimezone = bookingRecord?.participantTimezone ?? null;
      const platform = bookingRecord?.meetingPlatform
        ?? (project?.meetingPlatformPreference !== "auto" ? project?.meetingPlatformPreference : null);
      if (platform === "zoom" || platform === "teams") {
        meetingPlatformLabel = platform === "zoom" ? "Zoom" : "Microsoft Teams";
      } else if (bookingRecord?.zoomAccountId) {
        meetingPlatformLabel = "Zoom";
      } else {
        meetingPlatformLabel = "Microsoft Teams";
      }
      if (bookingRecord?.zoomAccount) {
        hasZoomAccount = true;
        zoomAccountLabel = bookingRecord.zoomAccount.label;
        zoomAccountEmail = bookingRecord.zoomAccount.zoomEmail;
      }
    } catch {}

    const isDemo = isDemoProjectId(project.id);
    const logo = await getEmailLogo(project.id);

    const baseCtx: Record<string, string> = {
      participant_name: booking.participantName,
      participant_email: booking.participantEmail,
      project_name: project.name ?? "",
      company_name: project.company ?? "",
      admin_name: admin?.name ?? "",
      meeting_link: `${baseUrl}/manage/${booking.id}`,
      booking_link: `${baseUrl}/book/${project.slug}`,
      company_logo: "",
      is_feedback: "",
      meeting_platform_label: meetingPlatformLabel,
      has_meeting_link: "",
      no_meeting_link: "true",
      zoom_account_label: zoomAccountLabel,
      zoom_account_email: zoomAccountEmail,
      has_zoom_account: hasZoomAccount ? "true" : "",
      no_zoom_account: hasZoomAccount ? "" : "true",
      ...extraCtx,
    };

    // Set has_meeting_link if the meeting_link override is an actual URL
    const joinUrl = /^https?:\/\//.test(extraCtx?.meeting_link ?? "") ? extraCtx!.meeting_link : null;
    if (joinUrl) {
      baseCtx.has_meeting_link = "true";
      baseCtx.no_meeting_link = "";
    } else if (isDemo) {
      // Leaves out both the link and the promise that one is coming.
      baseCtx.has_meeting_link = "true";
    }

    const notes = isDemo || category === "cancellation_notice" ? {} : await bookingEmailNotes(booking.id, category);

    type Recipient = { email: string; role: EmailAudience; timezone: string | null; adminLink?: boolean };
    const recipients: Recipient[] = [
      { email: booking.participantEmail, role: "participant", timezone: participantTimezone },
    ];

    if (admin?.email) {
      recipients.push({ email: admin.email, role: recipientRoleFor(admin), timezone: admin.timezone, adminLink: true });
    }
    if (project.ownerId) {
      const owner = await db.admin.findUnique({
        where: { id: project.ownerId },
        select: { id: true, email: true, role: true, notifyOnBooking: true, timezone: true },
      });
      if (owner?.email && owner.notifyOnBooking && owner.id !== admin?.id) {
        recipients.push({ email: owner.email, role: recipientRoleFor(owner), timezone: owner.timezone, adminLink: true });
      }
    }

    // Dedupe by email: when multiple roles resolve to the same address,
    // keep the highest-privilege role (super_admin > admin > participant)
    // to avoid firing multiple Resend calls to the same inbox in rapid
    // succession, which can cause silent drops by the email provider.
    const ROLE_PRIORITY: Record<EmailAudience, number> = { super_admin: 3, admin: 2, participant: 1 };
    const seenByemail = new Map<string, Recipient>();
    for (const r of recipients) {
      const key = r.email.toLowerCase();
      const existing = seenByemail.get(key);
      if (!existing || ROLE_PRIORITY[r.role] > ROLE_PRIORITY[existing.role]) {
        seenByemail.set(key, { ...r, adminLink: r.adminLink || existing?.adminLink });
      } else if (existing) {
        existing.adminLink = existing.adminLink || r.adminLink;
      }
    }
    const dedupedRecipients = [...seenByemail.values()];

    console.log(`[notify] recipients=${JSON.stringify(dedupedRecipients.map(r => ({ email: r.email, role: r.role, adminLink: !!r.adminLink })))}`);

    const resendApiKey = process.env.RESEND_API_KEY ?? "";
    console.log(`[notify] RESEND_API_KEY present=${resendApiKey.length > 0} length=${resendApiKey.length}`);
    const resend = new Resend(resendApiKey);

    for (const recipient of dedupedRecipients) {
      // Everyone sees the session in their own timezone.
      const ctx = { ...baseCtx, ...sessionFields(booking, project.timezone, ownZone(recipient.timezone, project.timezone), previous) };
      const isParticipant = recipient.role === "participant";
      if (isParticipant && hideInterviewer) {
        ctx.is_feedback = "true";
        ctx.admin_name = HIDDEN_INTERVIEWER;
      }
      if (recipient.adminLink) {
        if (recipient.role === "admin" || recipient.role === "super_admin") {
          const adminToken = signManageAdminToken(booking.id, recipient.email);
          ctx.manage_booking_link = `${baseUrl}/manage/${booking.id}?token=${encodeURIComponent(adminToken)}`;
        } else {
          ctx.manage_booking_link = `${baseUrl}/admin/calendar`;
        }
      }
      // For booking_confirmation, select template by audience; other categories use the single template.
      // Template lookup is inside the per-recipient try/catch so one recipient's
      // missing template doesn't abort sends to the remaining recipients.
      let rendered: { subject: string; bodyHtml: string } | null = null;
      console.log(`[notify] SENDING to=${recipient.email} role=${recipient.role}`);
      try {
        const recipientTemplate = category === "booking_confirmation"
          ? await getActiveTemplateByAudience(category, recipient.role, booking.projectId)
          : template;
        rendered = renderWithLogo(recipientTemplate, ctx, logo, isDemo && isParticipant ? renderDemoVisitorEmail : renderTemplate);
        if (category === "reschedule_notice" && joinUrl && !rendered.bodyHtml.includes(escapeHtml(joinUrl))) {
          rendered.bodyHtml = addParagraph(rendered.bodyHtml, joinParagraph(joinUrl, meetingPlatformLabel), "above sign-off");
        }
        const note = isParticipant ? notes.participant : notes.staff;
        if (note) rendered.bodyHtml = addParagraph(rendered.bodyHtml, note, "above sign-off");
        const result = await resend.emails.send({
          from: getEmailFrom(),
          replyTo: getEmailReplyTo(),
          to: recipient.email,
          subject: rendered.subject,
          html: rendered.bodyHtml,
          text: stripHtml(rendered.bodyHtml),
        });
        if (result.error || !result.data?.id) {
          throw new Error(result.error?.message ?? "Resend did not return an email id");
        }
        console.log(`[notify] SENT to=${recipient.email} resendId=${result.data.id}`);
        await logNotification({
          templateId: template.id,
          category,
          projectId: booking.projectId,
          recipientEmail: recipient.email,
          recipientRole: recipient.role,
          subject: rendered.subject,
          renderedBody: rendered.bodyHtml,
          status: "sent",
        });
        console.log(`[notify] LOGGED to=${recipient.email} status=sent`);
      } catch (err) {
        console.error(`[notify] SEND_FAILED to=${recipient.email} role=${recipient.role}:`, err);
        await logNotification({
          templateId: template.id,
          category,
          projectId: booking.projectId,
          recipientEmail: recipient.email,
          recipientRole: recipient.role,
          subject: rendered?.subject ?? `Notification (${category})`,
          renderedBody: rendered?.bodyHtml ?? `<p>Notification delivery failed</p>`,
          status: "failed",
        }).catch((logErr) => console.error(`[notify] LOG_FAILED to=${recipient.email}:`, logErr));
      }
    }
    console.log(`[notify] DONE category=${category} bookingId=${booking.id}`);
  } catch (err) {
    console.error(`[notify] OUTER_CATCH category=${category} bookingId=${booking.id}:`, err);
  }
}

export async function getEligibleAdmins(
  projectId: string,
  dateKey: string,
  time: string,
  tx?: Prisma.TransactionClient
): Promise<string[]> {
  const client = tx ?? db;

  const project = await client.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: {
      timezone: true,
      durationMinutes: true,
      bufferMinutes: true,
      maxSessionsPerAdminPerDay: true,
    },
  });
  if (!project) return [];

  const projectAdminRows = await client.projectAdmin.findMany({
    where: { projectId, admin: { isActive: true } },
    select: { adminId: true },
  });
  const candidateIds = projectAdminRows.map((pa) => pa.adminId);
  if (candidateIds.length === 0) return [];

  const certifiedIds: string[] = [];
  for (const adminId of candidateIds) {
    if (await isAdminCertifiedForProject(projectId, adminId, client)) {
      certifiedIds.push(adminId);
    }
  }
  if (certifiedIds.length === 0) return [];

  const rangeAvailable: string[] = [];
  for (const adminId of certifiedIds) {
    const available = await isAdminAvailableForSlot(
      adminId,
      windowFrom(sessionStartMs(dateKey, time, project.timezone), project.durationMinutes),
      dateKey,
      project.timezone,
      client
    );
    if (available) rangeAvailable.push(adminId);
  }
  if (rangeAvailable.length === 0) return [];

  const bookingsToday = await client.booking.findMany({
    where: {
      projectId,
      dateKey,
      adminId: { in: rangeAvailable },
      status: "confirmed",
    },
    select: { adminId: true },
  });

  const adminDayCounts: Record<string, number> = {};
  const blockedAdmins = new Set<string>();
  for (const b of bookingsToday) {
    adminDayCounts[b.adminId] = (adminDayCounts[b.adminId] ?? 0) + 1;
  }

  for (const [adminId, count] of Object.entries(adminDayCounts)) {
    if (count >= project.maxSessionsPerAdminPerDay) {
      blockedAdmins.add(adminId);
    }
  }

  for (const adminId of rangeAvailable) {
    if (blockedAdmins.has(adminId)) continue;
    const conflict = await hasSchedulingConflict(adminId, dateKey, time, project, undefined, client);
    if (conflict) blockedAdmins.add(adminId);
  }

  return rangeAvailable.filter((id) => !blockedAdmins.has(id));
}

export async function validateAdminChoice(
  projectId: string,
  adminId: string,
  dateKey: string,
  time: string,
  tx?: Prisma.TransactionClient
): Promise<boolean> {
  const eligible = await getEligibleAdmins(projectId, dateKey, time, tx);
  return eligible.includes(adminId);
}

export async function pickAvailableAdmin(
  projectId: string,
  dateKey: string,
  time: string,
  tx?: Prisma.TransactionClient
): Promise<AdminInfo | null> {
  const client = tx ?? db;

  const available = await getEligibleAdmins(projectId, dateKey, time, tx);
  if (available.length === 0) return null;

  const totalCounts = await client.booking.groupBy({
    by: ["adminId"],
    where: {
      projectId,
      adminId: { in: available },
      status: "confirmed",
    },
    _count: { id: true },
  });

  const countMap: Record<string, number> = {};
  for (const row of totalCounts) {
    countMap[row.adminId] = row._count.id;
  }

  available.sort((a, b) => {
    const ca = countMap[a] ?? 0;
    const cb = countMap[b] ?? 0;
    if (ca !== cb) return ca - cb;
    return a.localeCompare(b);
  });

  const picked = await client.admin.findUnique({
    where: { id: available[0] },
    select: { id: true, name: true, initials: true },
  });

  return picked;
}

/**
 * Picks a free interviewer and holds them until the transaction ends, so two
 * bookings can't both have them. "busy" means someone is free, but other
 * bookings kept us waiting for them.
 */
async function holdAvailableAdmin(
  projectId: string, dateKey: string, time: string, tx: Prisma.TransactionClient
): Promise<AdminInfo | "busy" | null> {
  let busy = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    busy = false;
    const picked = await pickAvailableAdmin(projectId, dateKey, time, tx);
    if (!picked) break;
    if (!(await acquireAdvisoryLock(tx, `badm:${picked.id}`))) { busy = true; continue; }
    // They may have been booked while we waited.
    if (await isAdminEligibleForSlot(projectId, picked.id, dateKey, time, tx)) return picked;
  }
  return busy ? "busy" : null;
}

export type AdminInfoBrief = { id: string; name: string; initials: string };

export async function getSlotAdminMap(
  projectId: string,
  availability: Record<string, string[]>
): Promise<Record<string, Record<string, AdminInfoBrief[]>>> {
  const slotAdmins: Record<string, Record<string, AdminInfoBrief[]>> = {};
  const client = db;

  const adminCache = new Map<string, AdminInfoBrief>();

  for (const [dateKey, times] of Object.entries(availability)) {
    slotAdmins[dateKey] = {};
    for (const time of times) {
      const eligibleIds = await getEligibleAdmins(projectId, dateKey, time);
      const admins: AdminInfoBrief[] = [];
      for (const id of eligibleIds) {
        let brief = adminCache.get(id);
        if (!brief) {
          const row = await client.admin.findUnique({
            where: { id },
            select: { id: true, name: true, initials: true },
          });
          if (row) {
            brief = row;
            adminCache.set(id, brief);
          }
        }
        if (brief) admins.push(brief);
      }
      slotAdmins[dateKey][time] = admins;
    }
  }

  return slotAdmins;
}

export async function getParticipantBookingCount(
  projectId: string,
  participantEmail: string,
  tx?: Prisma.TransactionClient,
): Promise<number> {
  const client = tx ?? db;
  const wanted = participantEmail.toLowerCase().trim();
  // Addresses are saved as typed, so compare them ignoring capitals.
  const similar = await client.booking.findMany({
    where: { projectId, participantEmail: { contains: wanted, mode: "insensitive" }, status: "confirmed" },
    select: { participantEmail: true },
  });
  return similar.filter((b) => b.participantEmail.toLowerCase().trim() === wanted).length;
}

const EMAIL_LIMIT_MS = 24 * 60 * 60 * 1000;
const BOOKINGS_PER_EMAIL = 5;

/**
 * Whether this inbox has had its fill of new bookings in the last 24 hours,
 * across all projects. Counts the bookings themselves, so a restart doesn't
 * reset it. Cancelled ones count; moving one doesn't add another.
 */
async function emailLimitReached(client: Prisma.TransactionClient, email: string): Promise<boolean> {
  const recent = await client.booking.findMany({
    where: {
      createdAt: { gte: new Date(Date.now() - EMAIL_LIMIT_MS) },
      rescheduledFromId: null,
      projectId: { not: DEMO_PROJECT_ID }, // has its own limit
      participantEmail: { contains: email.trim().slice(email.trim().lastIndexOf("@")), mode: "insensitive" },
    },
    select: { participantEmail: true },
  });
  return recent.filter((b) => inboxOf(b.participantEmail) === inboxOf(email)).length >= BOOKINGS_PER_EMAIL;
}

type BookingOk = {
  ok: true;
  booking: { id: string; adminId: string; dateKey: string; time: string };
  admin: AdminInfo;
  sessionTypeId: string | null;
  sessionTypeName: string | null;
};
type BookingErr = { ok: false; reason: "slot_full" | "no_admin_available" | "too_short_notice" | "admin_not_eligible" | "max_bookings_reached" | "project_unavailable" | "project_not_accepting" | "demo_limit_reached" | "email_limit_reached" | "check_details" | "busy" | ConsentRefusal };
type BookingResult = BookingOk | BookingErr;

function validZoneOrNull(zone: unknown): string | null {
  return typeof zone === "string" && isValidTimeZone(zone) ? zone : null;
}

export async function createBooking(input: {
  projectId: string;
  dateKey: string;
  time: string;
  participantName: string;
  participantEmail: string;
  adminId?: string;
  sessionTypeId?: string;
  participantTimezone?: string | null;
  /** What they ticked. Checked against the wording that applies now. */
  consent?: ConsentAnswers;
}, { noEmailLimit = false, askedBy = "participant", source = "booking" }: {
  /** For the team, and for people taking up a waitlist offer. Never pass on a visitor's request here. */
  noEmailLimit?: boolean;
  /** "team": someone from the team is booking for another person, who is asked by email instead. */
  askedBy?: "participant" | "team";
  /** How they got here. Anything but "booking" is a link only this person was sent. */
  source?: "booking" | "personal_link" | "waitlist_claim";
} = {}): Promise<BookingResult> {
  if (!isValidParticipant(input.participantName, input.participantEmail)) return { ok: false, reason: "check_details" };
  const recordCreated = (created: BookingOk, client?: Prisma.TransactionClient) =>
    recordAudit({
      action: "booking_created",
      actorType: "participant",
      actorId: created.booking.adminId,
      actorLabel: input.participantName,
      entityType: "Booking",
      entityId: created.booking.id,
      projectId: input.projectId,
      afterState: {
        dateKey: input.dateKey, time: input.time,
        participantName: input.participantName,
        participantEmail: input.participantEmail,
        adminId: created.booking.adminId,
        sessionTypeId: created.sessionTypeId,
        sessionTypeName: created.sessionTypeName,
      },
    }, client);

  try {
    const result: BookingResult = await db.$transaction(
      async (tx): Promise<BookingResult> => {
        // Serialize writers of THIS slot (project + dateKey + time) at the
        // database level. Only bookings for the same slot contend on the lock,
        // so unrelated slots never block or abort each other. The lock is
        // transaction-scoped (released at commit/rollback) and waiters queue on
        // Postgres' advisory-lock primitives — not on Serializable predicate
        // conflicts — which is what lets non-contending slots proceed in
        // parallel without phantom serialization aborts.
        const slotLocked = await acquireAdvisoryLock(tx, `bslot:${input.projectId}|${input.dateKey}|${input.time}`);
        if (!slotLocked) {
          return { ok: false as const, reason: "busy" as const };
        }

        if (!(await lockLiveProject(tx, input.projectId))) {
          return { ok: false as const, reason: "project_unavailable" as const };
        }
        // Read after the lock, so a project paused a moment ago is refused too.
        const refusal = await bookingRefusal(input.projectId, tx);
        if (refusal) return { ok: false as const, reason: refusal };

        const project = await tx.project.findUnique({
          where: { id: input.projectId },
          select: {
            sessionCapacity: true, minNoticeHours: true, timezone: true, assignmentMode: true,
            maxBookingsPerParticipant: true,
            defaultSessionType: { select: { id: true, name: true, classification: true } },
          },
        });
        if (!project) {
          return { ok: false as const, reason: "slot_full" as const };
        }

        const consent = await checkAnswers(tx, {
          projectId: input.projectId, email: input.participantEmail, answers: input.consent, askedBy, known: source !== "booking",
        });
        if ("refused" in consent) return { ok: false as const, reason: consent.refused };

        const isDemo = isDemoProjectId(input.projectId);
        if (isDemo) {
          // One at a time, so bookings made together can't pass the limit.
          if (!(await acquireAdvisoryLock(tx, "demo-limit"))) return { ok: false as const, reason: "slot_full" as const };
          if (await demoLimitReached(tx, input.participantEmail)) return { ok: false as const, reason: "demo_limit_reached" as const };
        } else if (!noEmailLimit) {
          if (!(await acquireAdvisoryLock(tx, `bemail:${inboxOf(input.participantEmail)}`))) return { ok: false as const, reason: "busy" as const };
          if (await emailLimitReached(tx, input.participantEmail)) return { ok: false as const, reason: "email_limit_reached" as const };
        }

        // Saved with the booking, so it stays true if the type is renamed or the
        // project's default changes. An unknown or inactive type means the default.
        const chosenType = input.sessionTypeId
          ? await tx.sessionType.findFirst({
              where: { id: input.sessionTypeId, isActive: true },
              select: { id: true, name: true, classification: true },
            })
          : null;
        const sessionType = chosenType ?? project.defaultSessionType;

        // Server-side min-notice gate: the availability display now hides
        // slots within the notice window, but the booking API enforces the
        // rule too as a defense-in-depth measure.
        // Negative hoursUntilSession also rejects slots already in the past.
        const hoursUntil = hoursUntilSession(input.dateKey, input.time, project.timezone);
        if (hoursUntil < project.minNoticeHours) {
          return { ok: false as const, reason: "too_short_notice" as const };
        }

        if (!localTimeExists(input.dateKey, input.time, project.timezone)) {
          return { ok: false as const, reason: "slot_full" as const };
        }

        const existingCount = await tx.booking.count({
          where: {
            projectId: input.projectId,
            dateKey: input.dateKey,
            time: input.time,
            status: "confirmed",
          },
        });
        if (existingCount >= project.sessionCapacity) {
          await rescindOffersForSlot(input.projectId, input.dateKey, input.time, tx);
          return { ok: false as const, reason: "slot_full" as const };
        }

        if (project.maxBookingsPerParticipant != null) {
          const participantCount = await getParticipantBookingCount(
            input.projectId, input.participantEmail, tx,
          );
          if (participantCount >= project.maxBookingsPerParticipant) {
            return { ok: false as const, reason: "max_bookings_reached" as const };
          }
        }

        // Admin assignment is serialized per admin: two concurrent bookings must
        // not both assign the same admin to overlapping times. Projects can store
        // the same moment under different dates and times, so the lock covers the
        // admin rather than the slot; different admins proceed independently. After taking the admin's lock we re-validate because
        // the admin may have just been booked at this slot by another project.
        let admin: AdminInfo | null = null;

        // Someone who mustn't know who the interviewer is can't choose them either.
        if (project.assignmentMode === "PARTICIPANT_CHOICE" && input.adminId && sessionType?.classification !== "FEEDBACK") {
          // PARTICIPANT_CHOICE: lock the participant's chosen admin, then
          // re-validate all five eligibility gates inside the lock.
          const adminLocked = await acquireAdvisoryLock(tx, `badm:${input.adminId}`);
          if (adminLocked && await validateAdminChoice(input.projectId, input.adminId, input.dateKey, input.time, tx)) {
            const row = await tx.admin.findUnique({
              where: { id: input.adminId },
              select: { id: true, name: true, initials: true },
            });
            if (row) admin = row;
          }
          if (!admin) {
            return { ok: false as const, reason: "admin_not_eligible" as const };
          }
        } else {
          // AUTO mode (default): system picks the admin. Any passed adminId is ignored.
          const held = await holdAvailableAdmin(input.projectId, input.dateKey, input.time, tx);
          if (held === "busy") return { ok: false as const, reason: "busy" as const };
          if (!held) return { ok: false as const, reason: "no_admin_available" as const };
          admin = held;
        }

        await tx.participant.upsert({
          where: {
            projectId_email: {
              projectId: input.projectId,
              email: input.participantEmail,
            },
          },
          update: { name: input.participantName, status: "booked" },
          create: {
            projectId: input.projectId,
            name: input.participantName,
            email: input.participantEmail,
            status: "booked",
          },
        });

        const booking = await tx.booking.create({
          data: {
            projectId: input.projectId,
            adminId: admin.id,
            participantName: input.participantName,
            participantEmail: input.participantEmail,
            dateKey: input.dateKey,
            time: input.time,
            status: "confirmed",
            sessionTypeId: sessionType?.id ?? null,
            sessionTypeName: sessionType?.name ?? null,
            participantTimezone: validZoneOrNull(input.participantTimezone),
            ...consent.booking,
          },
          select: { id: true, adminId: true, dateKey: true, time: true },
        });
        await saveRecords(tx, {
          projectId: input.projectId, bookingId: booking.id, name: input.participantName, email: input.participantEmail, source,
        }, consent.records);

        // The slot just filled (capacity reached): rescind any outstanding
        // waitlist offers for it so they can't be claimed after the fact.
        if (existingCount + 1 >= project.sessionCapacity) {
          await rescindOffersForSlot(input.projectId, input.dateKey, input.time, tx);
        }

        const created = {
          ok: true as const, booking, admin, sessionTypeId: sessionType?.id ?? null, sessionTypeName: sessionType?.name ?? null,
        };
        // The demo's limit counts these, so the next booking has to see it.
        if (isDemo) await recordCreated(created, tx);
        return created;
      },
      {
        isolationLevel: "ReadCommitted",
        maxWait: 15000, // a whole group may be booking at once
        timeout: 10000,
      }
    );

    if (result.ok) {
      const { id, adminId } = result.booking;
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
      const sendConfirmation = (extra: Record<string, string> = {}) =>
        sendNotification("booking_confirmation", {
          id,
          projectId: input.projectId,
          participantName: input.participantName,
          participantEmail: input.participantEmail,
          dateKey: input.dateKey,
          time: input.time,
          adminId,
        }, { ...extra, manage_booking_link: `${baseUrl}/manage/${id}` });

      // The demo has no real meeting, so there is nothing to follow up with.
      if (isDemoProjectId(input.projectId)) {
        await sendConfirmation();
        return result;
      }

      recordCreated(result).catch(() => {});

      // 1. Immediate send with placeholder link.
      await sendConfirmation({ meeting_link: "No meeting link available yet — details will follow" });

      // 2. Provision, then send a follow-up either way.
      try {
        await provisionMeeting(input.projectId, id);
      } catch (err) {
        console.error("Failed to provision meeting:", err);
      }
      const updated = await getJoinLink(id);
      // Cancelled or moved in the meantime: they have had an email about that.
      if (updated.status === "confirmed") {
        await sendConfirmation({ meeting_link: updated.joinUrl ?? "Meeting link not available" });
      }
    }

    return result;
  } catch (err: any) {
    // P2002: unique constraint violation (race on the slot's uniqueness).
    // Serialization conflict: a concurrent transaction just took the slot
    // (Postgres 40001 / Prisma P2034, in whatever shape the driver adapter
    // surfaces it). Both outcomes mean the slot was just taken — return
    // slot_full, not a 500.
    if (err?.code === "P2002" || isSerializationConflict(err)) {
      await rescindOffersForSlot(input.projectId, input.dateKey, input.time).catch(() => {});
      return { ok: false, reason: "slot_full" };
    }
    // Too many bookings at once to get a turn in time. Nothing was saved.
    if (err?.code === "P2028") return { ok: false, reason: "busy" };
    throw err;
  }
}

async function getJoinLink(bookingId: string): Promise<{ status?: string; joinUrl: string | null }> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { status: true, meetingPlatform: true, zoomJoinUrl: true, teamsJoinUrl: true },
  });
  return {
    status: booking?.status,
    joinUrl: (booking?.meetingPlatform === "zoom" ? booking.zoomJoinUrl : booking?.teamsJoinUrl) ?? null,
  };
}

/** Cancels a confirmed booking. Returns null if it was already cancelled, moved or completed. */
export async function cancelBooking(bookingId: string, actor?: { actorType: string; actorLabel: string }) {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, projectId: true, dateKey: true, time: true, participantName: true, participantEmail: true, adminId: true },
  });
  if (!booking) return null;

  // The old copy of a moved booking still knows the meeting, which now belongs
  // to the new copy, so only a confirmed booking can be cancelled.
  const { count } = await db.booking.updateMany({
    where: { id: bookingId, status: "confirmed" },
    data: { status: "cancelled" },
  });
  if (count === 0) return null;

  recordAudit({
    action: "booking_cancelled",
    actorType: actor?.actorType ?? "admin",
    actorId: booking.adminId,
    actorLabel: actor?.actorLabel ?? "System Admin",
    entityType: "Booking",
    entityId: booking.id,
    projectId: booking.projectId,
    beforeState: { status: "confirmed" },
    afterState: { status: "cancelled" },
  }).catch(() => {});

  offerNextWaitlistEntry(booking.projectId, booking.dateKey, booking.time).catch((err) => {
    console.error("Failed to offer waitlist entry after cancellation:", err);
  });

  removeMeeting(booking.projectId, booking.id).catch((err) => {
    console.error("Failed to remove meeting after cancellation:", err);
  });

  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
  sendNotification("cancellation_notice", {
    id: booking.id,
    projectId: booking.projectId,
    participantName: booking.participantName,
    participantEmail: booking.participantEmail,
    dateKey: booking.dateKey,
    time: booking.time,
    adminId: booking.adminId,
  }, {
    manage_booking_link: `${baseUrl}/manage/${booking.id}`,
  }).catch(() => {});

  return booking;
}

type RescheduleOk = {
  ok: true;
  oldBooking: { id: string; adminId: string; dateKey: string; time: string };
  newBooking: { id: string; adminId: string; dateKey: string; time: string };
};
type RescheduleErr = { ok: false; reason: "not_found" | "already_resolved" | "slot_full" | "no_admin_available" | "project_archived" | "busy" };
type RescheduleResult = RescheduleOk | RescheduleErr;

export async function rescheduleBookingTime(
  bookingId: string,
  newDateKey: string,
  newTime: string,
  options?: { keepSameAdminIfPossible?: boolean; actor?: { actorType: string; actorLabel: string }; participantTimezone?: string }
): Promise<RescheduleResult> {
  const original = await db.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, projectId: true, adminId: true, dateKey: true, time: true, participantName: true, participantEmail: true, status: true },
  });
  if (!original) return { ok: false, reason: "not_found" };
  if (original.status !== "confirmed") return { ok: false, reason: "already_resolved" };

  try {
    const result: RescheduleResult = await db.$transaction(async (tx): Promise<RescheduleResult> => {
      // The same locks as a new booking, so neither can take the other's place.
      if (!(await acquireAdvisoryLock(tx, `bslot:${original.projectId}|${newDateKey}|${newTime}`))) {
        return { ok: false as const, reason: "busy" as const };
      }
      if (!(await lockLiveProject(tx, original.projectId))) return { ok: false as const, reason: "not_found" as const };

      const project = await tx.project.findUnique({
        where: { id: original.projectId },
        select: { sessionCapacity: true, status: true, timezone: true },
      });
      if (!project) return { ok: false as const, reason: "slot_full" as const };
      if (options?.actor?.actorType === "participant" && !canParticipantReschedule(project)) {
        return { ok: false as const, reason: "project_archived" as const };
      }
      if (!localTimeExists(newDateKey, newTime, project.timezone)) {
        return { ok: false as const, reason: "slot_full" as const };
      }

      const existingCount = await tx.booking.count({
        where: {
          projectId: original.projectId,
          dateKey: newDateKey,
          time: newTime,
          status: "confirmed",
        },
      });
      if (existingCount >= project.sessionCapacity) {
        return { ok: false as const, reason: "slot_full" as const };
      }

      let targetAdminId = original.adminId;
      if (options?.keepSameAdminIfPossible && !(await acquireAdvisoryLock(tx, `badm:${original.adminId}`))) {
        return { ok: false as const, reason: "busy" as const };
      }
      const keepAdmin = options?.keepSameAdminIfPossible
        && await isAdminEligibleForSlot(original.projectId, original.adminId, newDateKey, newTime, tx, original.id);
      if (!keepAdmin) {
        const held = await holdAvailableAdmin(original.projectId, newDateKey, newTime, tx);
        if (held === "busy") return { ok: false as const, reason: "busy" as const };
        if (!held) return { ok: false as const, reason: "no_admin_available" as const };
        targetAdminId = held.id;
      }

      // Read here, not earlier, in case its meeting was only just created.
      const moved = await tx.booking.update({
        where: { id: original.id, status: "confirmed" },
        data: { status: "rescheduled" },
        select: {
          sessionTypeId: true, sessionTypeName: true, participantTimezone: true, calendarEventId: true,
          teamsMeetingId: true, teamsJoinUrl: true, teamsProvisionStatus: true,
          meetingPlatform: true, zoomAccountId: true, zoomMeetingId: true, zoomAutoRecord: true,
          termsVersion: true, termsPending: true, termsRemindedAt: true, recordingChoice: true,
        },
      });

      const newBooking = await tx.booking.create({
        data: {
          projectId: original.projectId,
          adminId: targetAdminId,
          participantName: original.participantName,
          participantEmail: original.participantEmail,
          dateKey: newDateKey,
          time: newTime,
          status: "confirmed",
          rescheduledFromId: original.id,
          // Same session and same meeting at a new time.
          ...moved,
          participantTimezone: validZoneOrNull(options?.participantTimezone) ?? moved.participantTimezone,
        },
        select: { id: true, adminId: true, dateKey: true, time: true },
      });

      return { ok: true as const, oldBooking: { id: original.id, adminId: original.adminId, dateKey: original.dateKey, time: original.time }, newBooking };
    }, {
      isolationLevel: "ReadCommitted", // so checks made after a lock see what was just booked
      maxWait: 15000,
      timeout: 10000,
    });

    if (result.ok) {
      const a = options?.actor ?? { actorType: "admin", actorLabel: "System Admin" };
      recordAudit({
        action: "booking_rescheduled",
        actorType: a.actorType,
        actorId: result.oldBooking.adminId,
        actorLabel: a.actorLabel,
        entityType: "Booking",
        entityId: original.id,
        projectId: original.projectId,
        beforeState: { dateKey: original.dateKey, time: original.time, adminId: original.adminId },
        afterState: { dateKey: newDateKey, time: newTime, adminId: result.newBooking.adminId },
      }).catch(() => {});

      offerNextWaitlistEntry(original.projectId, original.dateKey, original.time).catch((err) => {
        console.error("Failed to offer waitlist after reschedule:", err);
      });

      // First, so the page and the email show the link that works now.
      await updateMeeting(original.projectId, result.newBooking.id).catch((err) => {
        console.error("Failed to update meeting after reschedule:", err);
      });

      const { status, joinUrl } = await getJoinLink(result.newBooking.id);
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
      if (status === "confirmed") {
        sendNotification("reschedule_notice", {
          id: result.newBooking.id,
          projectId: original.projectId,
          participantName: original.participantName,
          participantEmail: original.participantEmail,
          dateKey: newDateKey,
          time: newTime,
          adminId: result.newBooking.adminId,
        }, {
          booking_link: `${baseUrl}/manage/${result.newBooking.id}`,
          manage_booking_link: `${baseUrl}/manage/${result.newBooking.id}`,
          ...(joinUrl ? { meeting_link: joinUrl } : {}),
        }, { dateKey: original.dateKey, time: original.time }).catch(() => {});
      }
    }

    return result;
  } catch (err: any) {
    if (err?.code === "P2025") return { ok: false, reason: "already_resolved" }; // cancelled or moved just now
    if (err?.code === "P2002" || isSerializationConflict(err)) {
      return { ok: false, reason: "slot_full" };
    }
    if (err?.code === "P2028") return { ok: false, reason: "busy" }; // no turn in time; nothing changed
    throw err;
  }
}

export async function isAdminEligibleForSlot(
  projectId: string,
  adminId: string,
  dateKey: string,
  time: string,
  tx?: Prisma.TransactionClient,
  excludeBookingId?: string,
  skipAvailability?: boolean
): Promise<boolean> {
  const client = tx ?? db;
  const project = await client.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: { timezone: true, durationMinutes: true, bufferMinutes: true, maxSessionsPerAdminPerDay: true },
  });
  if (!project) return false;

  // Deactivated associates are never eligible for new/reassigned bookings.
  const candidate = await client.admin.findUnique({
    where: { id: adminId },
    select: { isActive: true },
  });
  if (!candidate?.isActive) return false;

  // Certification gate: associate must hold all of the project's required
  // certifications (if any). Zero requirements = eligible.
  if (!(await isAdminCertifiedForProject(projectId, adminId, client))) return false;

  if (!skipAvailability) {
    const slot = windowFrom(sessionStartMs(dateKey, time, project.timezone), project.durationMinutes);
    const available = await isAdminAvailableForSlot(adminId, slot, dateKey, project.timezone, client);
    if (!available) return false;
  }

  // maxSessionsPerAdminPerDay is project-scoped
  const dayBookings = await client.booking.findMany({
    where: { projectId, dateKey, adminId, status: "confirmed" },
    select: { time: true },
  });
  if (dayBookings.length >= project.maxSessionsPerAdminPerDay) return false;

  // Cross-project time-overlap check
  const conflict = await hasSchedulingConflict(adminId, dateKey, time, project, excludeBookingId, client);
  if (conflict) return false;

  return true;
}

/**
 * After a booking's interviewer changes: puts the new one on the calendar invite.
 * If that changes the join link (older Teams bookings), everyone is sent the
 * link that works.
 */
export async function updateMeetingForNewInterviewer(bookingId: string): Promise<void> {
  try {
    const booking = await db.booking.findUnique({
      where: { id: bookingId },
      select: { id: true, projectId: true, adminId: true, dateKey: true, time: true, participantName: true, participantEmail: true },
    });
    if (!booking) return;
    const { newLink } = await updateMeeting(booking.projectId, booking.id);
    if (!newLink || (await getJoinLink(booking.id)).status !== "confirmed") return;
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
    await sendNotification("booking_confirmation", booking, {
      meeting_link: newLink,
      manage_booking_link: `${baseUrl}/manage/${booking.id}`,
    });
  } catch (err) {
    console.error("Failed to update meeting after interviewer change:", err);
  }
}

export async function reassignBookingAdmin(
  bookingId: string,
  newAdminId: string,
  actorAdminId?: string,
  actorLabel?: string,
  skipAvailability?: boolean
): Promise<
  { ok: true; booking: { id: string; adminId: string; dateKey: string; time: string } }
  | { ok: false; reason: "not_found" | "already_resolved" | "admin_not_eligible" }
> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, projectId: true, adminId: true, dateKey: true, time: true, participantName: true, participantEmail: true, status: true },
  });
  if (!booking) return { ok: false, reason: "not_found" };
  if (booking.status !== "confirmed") return { ok: false, reason: "already_resolved" };

  // True no-op: reassigning to the admin already on the booking must succeed.
  // Re-running the eligibility checks here would count the booking itself as a
  // conflict (and against maxSessionsPerAdminPerDay), spuriously failing.
  if (newAdminId === booking.adminId) {
    return { ok: true, booking: { id: booking.id, adminId: booking.adminId, dateKey: booking.dateKey, time: booking.time } };
  }

  const eligible = await isAdminEligibleForSlot(booking.projectId, newAdminId, booking.dateKey, booking.time, undefined, undefined, skipAvailability);
  if (!eligible) return { ok: false, reason: "admin_not_eligible" };

  const updated = await db.booking.update({
    where: { id: bookingId },
    data: { adminId: newAdminId },
    select: { id: true, adminId: true, dateKey: true, time: true },
  });

  await recordAudit({
    action: "booking_rescheduled",
    actorType: actorAdminId ? "admin" : "system",
    actorId: actorAdminId,
    actorLabel: actorLabel ?? "System Admin",
    entityType: "Booking",
    entityId: booking.id,
    projectId: booking.projectId,
    beforeState: { dateKey: booking.dateKey, time: booking.time, adminId: booking.adminId },
    afterState: { dateKey: booking.dateKey, time: booking.time, adminId: newAdminId },
  });
  await updateMeetingForNewInterviewer(booking.id);

  return { ok: true, booking: updated };
}
