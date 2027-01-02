"use server";

import { auth } from "@/auth";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { db } from "@/lib/db";
import type { EmailAudience, EmailCategory } from "@prisma/client";
import {
  createProject as dataCreateProject,
  getProjectBySlug,
  TimezoneLockedError,
  updateProject as dataUpdateProject,
} from "@/lib/data/projects";
import { canManageProject, requireActiveSession, requireRole, requireProjectAccess, requireBookingAccess, type AuthorizationActor } from "@/lib/authz";
import { bookingRefusal, deleteProject, previewProjectDeletion, restoreProject } from "@/lib/data/project-deletion";
import { NOT_TAKING_BOOKINGS } from "@/lib/project-booking";
import { logoInitialsError } from "@/lib/logo-initials";
import { LogoError, processLogo, type ProcessedLogo } from "@/lib/logo-image";
import { saveProjectLogo } from "@/lib/data/project-logo";
import { isValidTimeZone, TIMEZONE_ERROR } from "@/lib/timezone";
import { setAdminAvailabilityBulk } from "@/lib/data/availability";
import { createBooking, cancelBooking } from "@/lib/data/bookings";
import { isSessionInPast } from "@/lib/slotHelpers";
import { joinWaitlist, claimWaitlistOffer } from "@/lib/data/waitlist";
import { createTemplateVersion } from "@/lib/data/templates";
import { sendTestEmail, type TemplateDraft } from "@/lib/data/notifications";
import { inviteAssociate } from "@/lib/data/admins";
import { previewAdminUnavailable, commitAdminUnavailable, previewDateShift, commitDateShift } from "@/lib/data/bulk-reschedule";
import { isOrgOwner, isSuperAdmin } from "@/lib/authz";
import { changeAdminRole, promoteToOrgOwner, deactivateAdmin, reactivateAdmin } from "@/lib/data/team";
import { setAdminRangesForDate } from "@/lib/data/availability-ranges";
import {
  createSessionType as dataCreateSessionType,
  updateSessionType as dataUpdateSessionType,
  softDeleteSessionType as dataSoftDeleteSessionType,
  reactivateSessionType as dataReactivateSessionType,
  ensureSeedSessionTypes,
  saveSessionTypeDefaults,
  sessionTypeUse,
} from "@/lib/data/session-types";
import type { DefaultsErrors, SessionTypeDefaults } from "@/lib/session-type-defaults";
import { sendInvitationsOnActivation } from "@/lib/data/participants";
import { updateParticipantStatus } from "@/lib/data/participants";
import { addParticipant, sendParticipantInvitationsForProject, removeParticipant } from "@/lib/data/participants";
import { reassignBookingAdmin } from "@/lib/data/bookings";
import { hidesInterviewer } from "@/lib/data/session-types";
import { recordAudit } from "@/lib/data/audit";
import { isValidParticipant, nameHasAddress } from "@/lib/participant-name";
import { answeringFor, isTeamMember, networkLimitReached } from "@/lib/public-limit";
import { consentSettingsProblem, saveConsentSettings, savePrivacy } from "@/lib/data/consent";
import { stopSessionsStillRecording, syncAllRecording } from "@/lib/data/recording";
import type { ConsentAnswers, ConsentRefusal, ConsentSettingsInput, PrivacyInput } from "@/lib/consent";
import {
  createCertification,
  updateCertification,
  deleteCertification,
  setAdminCertifications,
  setProjectCertificationRequirements,
} from "@/lib/data/certifications";
import type { CertificationRecord } from "@/lib/data/certifications";
import { createZoomAccount, setZoomAccountActive, deleteZoomAccount, syncZoomAccountsFromDirectory, listZoomPoolAccounts } from "@/lib/data/zoom";
import { listZoomPoolUsers, zoomPoolConfigured, getZoomPoolCredentials } from "@/lib/zoom/client";
import { upsertReminderSchedules, getReminderSchedules } from "@/lib/data/reminder-schedules";
import type { ReminderScheduleInput } from "@/lib/data/reminder-schedules";
import { verifyWaitlistClaimToken } from "@/lib/waitlist-claim-token";
import { checkAdminUnavailableAccess } from "@/lib/admin-unavailable-access";

async function activeActorForRoles(roles: readonly AuthorizationActor["role"][]): Promise<AuthorizationActor | null> {
  const active = await requireActiveSession(() => null);
  if (!active || !("id" in active)) return null;
  const roleChecked = requireRole(active, roles, () => null);
  return roleChecked && "id" in roleChecked ? roleChecked : null;
}

export async function saveAvailabilityAction(
  projectId: string,
  adminId: string,
  entries: { dateKey: string; time: string; selected: boolean }[]
) {
  const actor = await requireActiveSession();
  const isSelf = actor.id === adminId;
  const isOrgOwner = actor.role === "org_owner";
  const superAdminProject = actor.role === "super_admin"
    ? await db.project.findFirst({
        where: { id: projectId, ownerId: actor.id, admins: { some: { adminId } } },
        select: { id: true },
      })
    : null;
  if (!isSelf && !isOrgOwner && !superAdminProject) {
    throw new Error("Unauthorized");
  }
  await setAdminAvailabilityBulk(projectId, adminId, entries);
  revalidatePath(`/admin/availability/${projectId}`);
}

export async function createProjectAction(formData: {
  name: string;
  company: string;
  description: string;
  durationMinutes: number;
  dailyStart: string;
  dailyEnd: string;
  includeWeekends: boolean;
  minNoticeHours: number;
  timezone: string;
  bookingDeadlineDays: number;
  bufferMinutes: number;
  maxSessionsPerAdminPerDay: number;
  sessionCapacity: number;
  availabilityLockDate: Date;
  branding: { logoInitial: string; primaryColor: string; senderName: string };
  availabilityPeriodDays: number;
  adminIds: string[];
  ownerId?: string;
  certificationIds?: string[];
  autoCompleteBookings?: boolean;
  meetingPlatformPreference?: "zoom" | "teams" | "auto";
  assignmentMode?: "AUTO" | "PARTICIPANT_CHOICE";
  maxBookingsPerParticipant?: number | null;
  reminderSchedules?: ReminderScheduleInput[];
  defaultSessionTypeId?: string | null;
  consent?: ConsentSettingsInput;
  logo?: LogoChange;
}) {
  const actor = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!actor) return { ok: false as const, reason: "unauthorized" };

  if (formData.durationMinutes < 5 || formData.durationMinutes > 480) return { ok: false as const, reason: "Duration must be 5–480 minutes." };
  if (formData.availabilityPeriodDays < 1 || formData.availabilityPeriodDays > 365) return { ok: false as const, reason: "Availability period must be 1–365 days." };
  const initialsError = logoInitialsError(formData.branding.logoInitial);
  if (initialsError) return { ok: false as const, reason: initialsError };
  if (!isValidTimeZone(formData.timezone)) return { ok: false as const, reason: TIMEZONE_ERROR };
  const consentProblem = formData.consent && consentSettingsProblem(formData.consent);
  if (consentProblem) return { ok: false as const, reason: consentProblem };
  const logo = await readLogo(formData.logo);
  if (typeof logo === "string") return { ok: false as const, reason: logo };

  // One deleted while the form was open is left out, as it would be from a saved project.
  const certificationIds = (await db.certification.findMany({ where: { id: { in: formData.certificationIds ?? [] } }, select: { id: true } })).map((c) => c.id);

  const effectiveOwnerId = actor.role === "org_owner" ? formData.ownerId ?? actor.id : actor.id;
  const created = await dataCreateProject({ ...formData, ownerId: effectiveOwnerId });
  if (formData.consent) await saveConsentSettings(created.id, formData.consent, await namedActor(actor));
  if (logo) await saveProjectLogo(created.id, logo, await namedActor(actor));
  if (certificationIds.length > 0) {
    await setProjectCertificationRequirements({
      projectId: created.id,
      certificationIds,
      actor: {
        actorId: actor.id,
        actorLabel: actor.id,
      },
    });
  }
  if (formData.reminderSchedules && formData.reminderSchedules.length > 0) {
    await upsertReminderSchedules(created.id, formData.reminderSchedules);
  }
  revalidatePath("/admin/projects");
  redirect("/admin/projects");
}

/** A newly chosen picture (as base64), null to remove the logo, or undefined to leave it alone. */
type LogoChange = string | null;

/** Checks the picture again, because anything can be sent here. Returns what's wrong as text. */
async function readLogo(logo: LogoChange | undefined): Promise<ProcessedLogo | null | undefined | string> {
  if (logo === undefined || logo === null) return logo;
  try {
    return await processLogo(Buffer.from(String(logo), "base64"));
  } catch (err) {
    if (err instanceof LogoError) return `Logo: ${err.message}`;
    throw err;
  }
}

async function namedActor(actor: AuthorizationActor): Promise<{ id: string; name: string }> {
  const admin = await db.admin.findUnique({ where: { id: actor.id }, select: { name: true } });
  return { id: actor.id, name: admin?.name ?? actor.id };
}

/** Saves the organisation's privacy notice as a draft, or publishes it. */
export async function savePrivacyNoticeAction(input: PrivacyInput, publish: boolean) {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false as const, reason: "unauthorized" };
  return savePrivacy(input, publish === true, await namedActor(actor));
}

/** Switches off Zoom's automatic recording for upcoming sessions without everyone's permission. */
export async function stopZoomRecordingsAction() {
  const actor = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!actor) return { ok: false as const, reason: "unauthorized" };
  const result = await stopSessionsStillRecording(actor.role === "org_owner" ? undefined : actor.id);
  revalidatePath("/admin/zoom-pool");
  return { ok: true as const, ...result };
}

function participantProblem(name: string, email: string): "check_details" | "name_has_address" | null {
  if (!isValidParticipant(name, email)) return "check_details";
  return nameHasAddress(name) ? "name_has_address" : null;
}

export async function confirmBookingAction(input: {
  projectId: string;
  dateKey: string;
  time: string;
  participantName: string;
  participantEmail: string;
  participantId?: string;
  adminId?: string;
  sessionTypeId?: string;
  participantTimezone?: string;
  consent?: ConsentAnswers;
}): Promise<
  | { ok: true; adminName: string | null; calendarInviteSent: boolean; meetingPlatform: string | null; zoomJoinUrl: string | null; teamsJoinUrl: string | null; meetingFallbackReason: string | null }
  | { ok: false; reason: "slot_full" | "no_admin_available" | "rate_limited" | "too_short_notice" | "admin_not_eligible" | "max_bookings_reached" | "project_unavailable" | "project_not_accepting" | "demo_limit_reached" | "email_limit_reached" | "check_details" | "name_has_address" | "busy" | ConsentRefusal }
> {
  if (!input.projectId) return { ok: false, reason: "project_unavailable" };
  const problem = participantProblem(input.participantName, input.participantEmail);
  if (problem) return { ok: false, reason: problem };
  if (input.participantId) {
    const participant = await db.participant.findUnique({
      where: { id: input.participantId },
      select: { projectId: true, email: true },
    });
    if (
      !participant ||
      participant.projectId !== input.projectId ||
      participant.email.trim().toLowerCase() !== input.participantEmail.trim().toLowerCase()
    ) {
      return { ok: false, reason: "check_details" };
    }
  }

  if (await networkLimitReached("booking")) return { ok: false, reason: "rate_limited" };

  const result = await createBooking(input, {
    noEmailLimit: await isTeamMember(),
    askedBy: await answeringFor(input.participantEmail),
    source: input.participantId ? "personal_link" : "booking",
  });
  if (result.ok) {
    if (input.participantId) {
      updateParticipantStatus(input.participantId, "booked").catch(() => {});
    }
    revalidatePath(`/book/${input.projectId}`);
    const booking = await db.booking.findUnique({
      where: { id: result.booking.id },
      select: { meetingPlatform: true, zoomJoinUrl: true, teamsJoinUrl: true, meetingFallbackReason: true, calendarEventId: true },
    });
    return {
      ok: true,
      adminName: (await hidesInterviewer(result.booking.id)) ? null : result.admin.name,
      calendarInviteSent: !!booking?.calendarEventId,
      meetingPlatform: booking?.meetingPlatform ?? null,
      zoomJoinUrl: booking?.zoomJoinUrl ?? null,
      teamsJoinUrl: booking?.teamsJoinUrl ?? null,
      meetingFallbackReason: booking?.meetingFallbackReason ?? null,
    };
  }
  return result;
}

export async function updateProjectAction(
  slug: string,
  formData: {
    name: string;
    company: string;
    description: string;
    durationMinutes: number;
    dailyStart: string;
    dailyEnd: string;
    includeWeekends: boolean;
    minNoticeHours: number;
    timezone: string;
    bookingDeadlineDays: number;
    bufferMinutes: number;
    maxSessionsPerAdminPerDay: number;
    sessionCapacity: number;
    availabilityLockDate: Date;
    branding: { logoInitial: string; primaryColor: string; senderName: string };
    status: "draft" | "active" | "paused" | "closed" | "archived";
    availabilityPeriodDays: number;
    adminIds: string[];
    ownerId?: string;
    autoCompleteBookings?: boolean;
    meetingPlatformPreference?: "zoom" | "teams" | "auto";
    assignmentMode?: "AUTO" | "PARTICIPANT_CHOICE";
    maxBookingsPerParticipant?: number | null;
    lockRescheduleToOriginalAdmin?: boolean;
    reminderSchedules?: ReminderScheduleInput[];
    defaultSessionTypeId?: string | null;
    consent?: ConsentSettingsInput;
    logo?: LogoChange;
  }
): Promise<{
  ok: true;
  reassigned: number;
  flagged: number;
  flaggedBookings: { bookingId: string; reason: string }[];
} | { ok: false; reason: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };

  const project = await getProjectBySlug(slug);
  if (!project || !(await requireProjectAccess(actor, project.id, () => null))) {
    return { ok: false, reason: "unauthorized" };
  }

  if (formData.durationMinutes < 5 || formData.durationMinutes > 480) {
    return { ok: false, reason: "Duration must be 5–480 minutes." };
  }
  if (formData.availabilityPeriodDays < 1 || formData.availabilityPeriodDays > 365) {
    return { ok: false, reason: "Availability period must be 1–365 days." };
  }
  const initialsError = logoInitialsError(formData.branding.logoInitial, project.branding.logoInitial);
  if (initialsError) return { ok: false, reason: initialsError };
  // An older project may hold a timezone we no longer accept; it can keep it.
  if (formData.timezone !== project.timezone && !isValidTimeZone(formData.timezone)) {
    return { ok: false, reason: TIMEZONE_ERROR };
  }
  const consentProblem = formData.consent && consentSettingsProblem(formData.consent);
  if (consentProblem) return { ok: false, reason: consentProblem };
  const logo = await readLogo(formData.logo);
  if (typeof logo === "string") return { ok: false, reason: logo };

  const effectiveOwnerId = actor.role === "org_owner" ? formData.ownerId : actor.id;
  const wasActive = project.status === "active";
  let result: Awaited<ReturnType<typeof dataUpdateProject>>;
  try {
    result = await dataUpdateProject(slug, { ...formData, ownerId: effectiveOwnerId });
  } catch (err) {
    if (err instanceof TimezoneLockedError) return { ok: false, reason: err.message };
    throw err;
  }
  if (formData.reminderSchedules) {
    await upsertReminderSchedules(project.id, formData.reminderSchedules);
  }
  if (formData.consent) {
    const { recordingSwitched } = await saveConsentSettings(project.id, formData.consent, await namedActor(actor));
    if (recordingSwitched) {
      syncAllRecording(project.id).catch((err) => console.error("Failed to update Zoom recording after a project change:", err));
    }
  }
  if (logo !== undefined) await saveProjectLogo(project.id, logo, await namedActor(actor));
  revalidatePath("/admin/projects");
  revalidatePath(`/admin/projects/${slug}/edit`);
  revalidatePath(`/admin/projects/${project.id}/participants`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/needs-attention");

  if (!wasActive && formData.status === "active") {
    sendInvitationsOnActivation(project.id).catch((err) => {
      console.error("Failed to send activation invitations:", err);
    });
  }

  return {
    ok: true,
    reassigned: result.offboarding.reassigned.length,
    flagged: result.offboarding.flagged.length,
    flaggedBookings: result.offboarding.flagged,
  };
}

// ---------------------------------------------------------------------------
// Deleting and restoring projects — org_owner only
// ---------------------------------------------------------------------------

async function projectDeletionActor(actor: AuthorizationActor) {
  const admin = await db.admin.findUnique({ where: { id: actor.id }, select: { name: true } });
  return { id: actor.id, label: admin?.name ?? actor.id };
}

export async function previewProjectDeletionAction(projectId: string) {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false as const, reason: "unauthorized" as const };
  return previewProjectDeletion(projectId);
}

export async function deleteProjectAction(projectId: string, typedName: string) {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false as const, reason: "unauthorized" as const };
  const result = await deleteProject(projectId, String(typedName ?? ""), await projectDeletionActor(actor));
  if (result.ok) revalidatePath("/admin", "layout");
  return result;
}

export async function restoreProjectAction(projectId: string) {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false as const, reason: "unauthorized" as const };
  const result = await restoreProject(projectId, await projectDeletionActor(actor));
  if (result.ok) revalidatePath("/admin", "layout");
  return result;
}

export async function saveTemplateAction(formData: {
  category: EmailCategory;
  audience: EmailAudience;
  projectId: string | null;
  subject: string;
  bodyHtml: string;
}) {
  const actor = await requireActiveSession();
  const auditActor = await db.admin.findUnique({ where: { id: actor.id }, select: { name: true } });
  if (formData.projectId) await requireProjectAccess(actor, formData.projectId);
  else requireRole(actor, ["org_owner"]);
  await createTemplateVersion({ ...formData, actor: { id: actor.id, name: auditActor?.name ?? actor.id } });
  revalidatePath("/admin/templates");
  if (formData.projectId) {
    revalidatePath(`/admin/templates/${formData.projectId}/edit`);
  }
}

export async function cancelBookingAction(bookingId: string, projectId?: string) {
  const actor = await requireActiveSession();
  await requireBookingAccess(actor, bookingId);
  await cancelBooking(bookingId);
  revalidatePath("/admin/calendar");
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/my-dashboard");
  if (projectId) {
    revalidatePath(`/admin/projects/${projectId}/edit`);
  }
}

/**
 * Mark a session as completed.
 *
 * Server-side verification only: the caller must be the admin actually
 * assigned to the booking, the booking must be genuinely "awaiting
 * completion" (status confirmed, session time already past, project does
 * NOT auto-complete), and it must not have been completed already.
 */
export async function markBookingCompletedAction(
  bookingId: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const authResult = await requireActiveSession(() => null);
  if (!authResult || !("id" in authResult)) return { ok: false, reason: "unauthorized" };

  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      adminId: true,
      status: true,
      dateKey: true,
      time: true,
      projectId: true,
      participantName: true,
      project: { select: { timezone: true, autoCompleteBookings: true } },
    },
  });
  if (!booking) return { ok: false, reason: "not_found" };
  const bookingAccess = await requireBookingAccess(authResult, bookingId, () => ({ ok: false as const, reason: "not_assigned" as const }));
  if (!("id" in bookingAccess)) return bookingAccess;
  if (booking.adminId !== authResult.id) return { ok: false, reason: "not_assigned" };
  if (booking.status !== "confirmed") return { ok: false, reason: "not_awaiting" };
  if (booking.project.autoCompleteBookings) return { ok: false, reason: "auto_completed" };
  if (!isSessionInPast(booking.dateKey, booking.time, booking.project.timezone)) {
    return { ok: false, reason: "not_in_past" };
  }

  await db.booking.update({
    where: { id: bookingId },
    data: { status: "completed" },
  });

  recordAudit({
    action: "booking_completed",
    actorType: "admin",
    actorId: authResult.id,
    actorLabel: authResult.id,
    entityType: "Booking",
    entityId: bookingId,
    projectId: booking.projectId,
    beforeState: { status: "confirmed" },
    afterState: { status: "completed", participantName: booking.participantName, completedAt: new Date().toISOString() },
  }).catch(() => {});

  revalidatePath("/admin/my-area");
  revalidatePath("/admin/calendar");
  return { ok: true };
}

export async function joinWaitlistAction(input: {
  projectId: string;
  name: string;
  email: string;
  dateKey?: string;
  time?: string;
  timezone?: string;
  consent?: ConsentAnswers;
}) {
  if (!input.projectId || !input.email || !input.name) {
    throw new Error("Missing required fields");
  }

  const problem = participantProblem(input.name, input.email);
  if (problem) return { ok: false as const, reason: problem };
  if (await networkLimitReached("waitlist")) return { ok: false as const, reason: "rate_limited" as const };

  const joined = await joinWaitlist(input, { askedBy: await answeringFor(input.email) });
  if (!joined.ok) return joined;
  revalidatePath(`/book/${input.projectId}`);
  return { ok: true as const };
}

export async function claimWaitlistOfferAction(entryId: string, token: string, timezone?: string, consent?: ConsentAnswers) {
  const verified = verifyWaitlistClaimToken(token, entryId);
  if (!verified) {
    return { ok: false as const, reason: "offer_expired" as const };
  }
  const entry = await db.waitlistEntry.findUnique({ where: { id: entryId }, select: { email: true } });
  const result = await claimWaitlistOffer(entryId, verified.expiresAtMs, timezone, {
    consent,
    askedBy: entry ? await answeringFor(entry.email) : undefined,
  });
  if (!result.ok) return result;
  revalidatePath("/admin/waitlist");
  return { ok: true as const }; // no more than the page needs: this names the interviewer
}

export async function previewAdminUnavailableAction(adminId: string, fromDate: string, toDate: string) {
  const actor = await requireActiveSession();
  if (!(await checkAdminUnavailableAccess(actor, adminId, fromDate, toDate))) throw new Error("Forbidden");
  return previewAdminUnavailable(adminId, fromDate, toDate);
}

export async function commitAdminUnavailableAction(adminId: string, fromDate: string, toDate: string) {
  const actor = await requireActiveSession();
  if (!(await checkAdminUnavailableAccess(actor, adminId, fromDate, toDate))) throw new Error("Forbidden");
  const auditActor = await db.admin.findUnique({ where: { id: actor.id }, select: { name: true } });
  const result = await commitAdminUnavailable(adminId, fromDate, toDate, actor, auditActor?.name ?? actor.id);
  revalidatePath("/admin/calendar");
  revalidatePath("/admin/bulk-reschedule");
  return result;
}

export async function previewDateShiftAction(projectId: string, fromDate: string, toDate: string, offsetDays: number) {
  const actor = await requireActiveSession();
  await requireProjectAccess(actor, projectId);
  return previewDateShift(projectId, fromDate, toDate, offsetDays);
}

export async function commitDateShiftAction(projectId: string, fromDate: string, toDate: string, offsetDays: number) {
  const actor = await requireActiveSession();
  await requireProjectAccess(actor, projectId);
  const auditActor = await db.admin.findUnique({ where: { id: actor.id }, select: { name: true } });
  const result = await commitDateShift(projectId, fromDate, toDate, offsetDays, actor, auditActor?.name ?? actor.id);
  revalidatePath("/admin/calendar");
  revalidatePath("/admin/bulk-reschedule");
  return result;
}

export async function sendTestAction(templateId: string | null, recipientEmail: string, draft?: TemplateDraft) {
  const actor = await requireActiveSession();
  const auditActor = await db.admin.findUnique({ where: { id: actor.id }, select: { name: true } });
  const template = templateId
    ? await db.emailTemplate.findUnique({ where: { id: templateId }, select: { projectId: true } })
    : null;
  if (template?.projectId) await requireProjectAccess(actor, template.projectId);
  else requireRole(actor, ["org_owner"]);
  await sendTestEmail(templateId, recipientEmail, { id: actor.id, name: auditActor?.name ?? actor.id }, draft);
  if (templateId) revalidatePath(`/admin/templates/${templateId}/edit`);
}

export async function inviteAssociateAction(input: {
  name: string;
  email: string;
  projectId?: string;
  role?: "admin" | "super_admin";
}): Promise<{ id: string; name: string; initials: string; email: string; accountType: string | null; role: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) {
    redirect("/auth/signin");
  }

  if (actor.role !== "org_owner" && actor.role !== "super_admin") {
    redirect("/admin/my-area");
  }
  if (input.projectId) await requireProjectAccess(actor, input.projectId);

  // Only the org_owner may invite someone directly as a super_admin; a
  // super_admin inviting may only ever invite regular associates.
  const requestedRole = input.role ?? "admin";
  if (requestedRole === "super_admin" && actor.role !== "org_owner") {
    throw new Error("Only the organisation owner can invite a Super Admin.");
  }

  const hdrs = await headers();
  const ip = getClientIp(hdrs);
  if (!checkRateLimit(`invite:${ip}`, 10, 15 * 60 * 1000)) {
    throw new Error("Too many requests. Please try again later.");
  }

  const admin = await inviteAssociate({ ...input, role: requestedRole });
  revalidatePath("/admin/projects");
  revalidatePath("/admin/team");
  if (input.projectId) {
    revalidatePath(`/admin/projects/${input.projectId}/edit`);
  }
  return admin;
}

export async function changeAdminRoleAction(
  targetAdminId: string,
  newRole: "admin" | "super_admin"
): Promise<
  | { ok: true }
  | {
      ok: false;
      reason:
        | "not_allowed"
        | "target_not_found"
        | "cannot_change_org_owner_role";
    }
> {
  const authResult = await requireActiveSession((reason) => ({ ok: false as const, reason: reason === "unauthorized" ? "not_allowed" as const : "not_allowed" as const }));
  if (!("id" in authResult)) {
    return { ok: false, reason: "not_allowed" };
  }
  const roleResult = requireRole(authResult, ["org_owner", "super_admin"], () => ({ ok: false as const, reason: "not_allowed" as const }));
  if (!("id" in roleResult)) return roleResult;
  const result = await changeAdminRole(roleResult.id, targetAdminId, newRole);
  if (result.ok) {
    revalidatePath("/admin/team");
  }
  return result;
}

export async function promoteToOrgOwnerAction(
  targetAdminId: string,
  confirmationPhrase: string
): Promise<
  | { ok: true }
  | {
      ok: false;
      reason:
        | "not_org_owner"
        | "target_not_found"
        | "already_org_owner"
        | "confirmation_mismatch";
    }
> {
  const authResult = await requireActiveSession(() => ({ ok: false as const, reason: "not_org_owner" as const }));
  if (!("id" in authResult)) {
    return { ok: false, reason: "not_org_owner" };
  }
  const roleResult = requireRole(authResult, ["org_owner"], () => ({ ok: false as const, reason: "not_org_owner" as const }));
  if (!("id" in roleResult)) return roleResult;
  const result = await promoteToOrgOwner(
    roleResult.id,
    targetAdminId,
    confirmationPhrase
  );
  if (result.ok) {
    revalidatePath("/admin/team");
  }
  return result;
}

export async function deactivateAdminAction(
  targetAdminId: string
): Promise<
  | {
      ok: true;
      offboarding: { reassigned: number; flagged: number };
      projectsRemoved: number;
    }
  | {
      ok: false;
      reason:
        | "not_authorized"
        | "target_not_found"
        | "cannot_deactivate_self"
        | "cannot_deactivate_sole_org_owner";
    }
> {
  const authResult = await requireActiveSession(() => ({ ok: false as const, reason: "not_authorized" as const }));
  if (!("id" in authResult)) {
    return { ok: false, reason: "not_authorized" };
  }
  const roleResult = requireRole(authResult, ["org_owner", "super_admin"], () => ({ ok: false as const, reason: "not_authorized" as const }));
  if (!("id" in roleResult)) return roleResult;
  const result = await deactivateAdmin(roleResult.id, targetAdminId);
  if (result.ok) {
    revalidatePath("/admin/team");
    return {
      ok: true,
      offboarding: {
        reassigned: result.offboarding.reassigned.length,
        flagged: result.offboarding.flagged.length,
      },
      projectsRemoved: result.projectsRemoved.length,
    };
  }
  return result;
}

export async function reactivateAdminAction(
  targetAdminId: string
): Promise<{ ok: true } | { ok: false; reason: "not_authorized" | "target_not_found" }> {
  const authResult = await requireActiveSession(() => ({ ok: false as const, reason: "not_authorized" as const }));
  if (!("id" in authResult)) {
    return { ok: false, reason: "not_authorized" };
  }
  const roleResult = requireRole(authResult, ["org_owner", "super_admin"], () => ({ ok: false as const, reason: "not_authorized" as const }));
  if (!("id" in roleResult)) return roleResult;
  const result = await reactivateAdmin(roleResult.id, targetAdminId);
  if (result.ok) {
    revalidatePath("/admin/team");
  }
  return result;
}

export async function saveAvailabilityRangesAction(
  dateKey: string,
  ranges: { startTime: string; endTime: string }[]
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };
  const result = await setAdminRangesForDate(actor.id, dateKey, ranges);
  if (result.ok) {
    revalidatePath("/admin/my-availability");
  }
  return result;
}

export async function addParticipantAction(
  projectId: string,
  name: string,
  email: string
): Promise<
  | { ok: true; emailSent: boolean }
  | { ok: false; reason: string }
> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };
  const project = await db.project.findUnique({ where: { id: projectId }, select: { slug: true } });
  if (!project) {
    return { ok: false, reason: "project_not_found" };
  }
  const access = await requireProjectAccess(actor, projectId, () => null);
  if (!access || !("id" in access)) return { ok: false, reason: "unauthorized" };
  try {
    const { emailSent } = await addParticipant(projectId, name, email);
    revalidatePath(`/admin/projects/${project.slug}/participants`);
    revalidatePath(`/admin/projects/${projectId}/participants`);
    return { ok: true, emailSent };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function sendInvitesNowAction(
  projectId: string,
  participantIds?: string[]
): Promise<
  | { ok: true; sent: number; failed: number }
  | { ok: false; reason: string }
> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };
  const access = await requireProjectAccess(actor, projectId, () => null);
  if (!access || !("id" in access)) return { ok: false, reason: "unauthorized" };
  if ((await bookingRefusal(projectId)) === "project_not_accepting") {
    return { ok: false, reason: `${NOT_TAKING_BOOKINGS}, so no invitations were sent. They will be sent when you make the project active.` };
  }
  try {
    const result = await sendParticipantInvitationsForProject(projectId, participantIds);
    const project = await db.project.findUnique({ where: { id: projectId }, select: { slug: true } });
    if (project) {
      revalidatePath(`/admin/projects/${project.slug}/participants`);
    }
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function removeParticipantAction(
  participantId: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };
  try {
    const participant = await db.participant.findUnique({ where: { id: participantId }, select: { projectId: true } });
    if (!participant) return { ok: false, reason: "Participant not found" };
    const access = await requireProjectAccess(actor, participant.projectId, () => null);
    if (!access || !("id" in access)) return { ok: false, reason: "unauthorized" };
    await removeParticipant(participantId);
    revalidatePath("/admin/projects");
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function manuallyResolveFlaggedBookingAction(
  bookingId: string,
  newAdminId: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };

  const bookingAccess = await requireBookingAccess(actor, bookingId, () => null);
  if (!bookingAccess || !("id" in bookingAccess)) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const user = session?.user as { name?: string | null; email?: string | null } | undefined;
  const actorLabel = user?.name
    ? `${user.name} <${user.email ?? ""}>`
    : user?.email ?? actor.id;

  const result = await reassignBookingAdmin(bookingId, newAdminId, actor.id, actorLabel, true);
  if (!result.ok) {
    return { ok: false, reason: result.reason };
  }

  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { projectId: true },
  });
  if (booking) {
    const alreadyOnProject = await db.projectAdmin.findUnique({
      where: { projectId_adminId: { projectId: booking.projectId, adminId: newAdminId } },
    });
    if (!alreadyOnProject) {
      await db.projectAdmin.create({
        data: { projectId: booking.projectId, adminId: newAdminId },
      });
    }
  }

  // Clear the manual attention flag
  await db.booking.update({
    where: { id: bookingId },
    data: { needsManualAttention: false, manualAttentionReason: null },
  });

  await recordAudit({
    action: "booking_rescheduled",
    actorType: "admin",
    actorId: actor.id,
    actorLabel: `Manual reassignment: ${actorLabel}`,
    entityType: "Booking",
    entityId: bookingId,
    beforeState: { needsManualAttention: true, adminId: result.booking.adminId },
    afterState: { needsManualAttention: false, adminId: newAdminId },
  });

  revalidatePath("/admin/needs-attention");
  revalidatePath("/admin/dashboard");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Certification catalog — org_owner only
// ---------------------------------------------------------------------------

function certificationActorLabel(user: { name?: string | null; email?: string | null }): string {
  return user.name ? `${user.name} <${user.email ?? ""}>` : user.email ?? "";
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";
}

export async function createCertificationAction(
  name: string,
  description?: string
): Promise<{ ok: true; certification: CertificationRecord } | { ok: false; reason: string }> {
  const roleResult = await activeActorForRoles(["org_owner"]);
  if (!roleResult) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, reason: "Certification name is required." };
  try {
    const certification = await createCertification({
      name: trimmed,
      description,
      actorId: roleResult.id,
      actorLabel: certificationActorLabel(session?.user ?? {}),
    });
    revalidatePath("/admin/certifications");
    revalidatePath("/admin/team");
    return { ok: true, certification };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { ok: false, reason: "A certification with this name already exists." };
    }
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function updateCertificationAction(
  id: string,
  name: string,
  description?: string
): Promise<{ ok: true; certification: CertificationRecord } | { ok: false; reason: string }> {
  const roleResult = await activeActorForRoles(["org_owner"]);
  if (!roleResult) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, reason: "Certification name is required." };
  try {
    const certification = await updateCertification(id, {
      name: trimmed,
      description,
      actorId: roleResult.id,
      actorLabel: certificationActorLabel(session?.user ?? {}),
    });
    if (!certification) return { ok: false, reason: "not_found" };
    revalidatePath("/admin/certifications");
    revalidatePath("/admin/team");
    return { ok: true, certification };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { ok: false, reason: "A certification with this name already exists." };
    }
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function deleteCertificationAction(
  id: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const roleResult = await activeActorForRoles(["org_owner"]);
  if (!roleResult) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const deleted = await deleteCertification(id, {
    actorId: roleResult.id,
    actorLabel: certificationActorLabel(session?.user ?? {}),
  });
  if (!deleted) return { ok: false, reason: "not_found" };
  revalidatePath("/admin/certifications");
  revalidatePath("/admin/team");
  revalidatePath("/admin/projects");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Per-associate certification assignment
// ---------------------------------------------------------------------------

export async function setAdminCertificationsAction(
  adminId: string,
  certificationIds: string[]
): Promise<{ ok: true } | { ok: false; reason: string }> {
  // org_owner and super_admin can assign certifications to ANY associate
  // system-wide (super_admin via the Team page is a deliberate exception
  // to normal project-ownership scoping).
  const roleResult = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!roleResult) return { ok: false, reason: "unauthorized" };
  const session = await auth();

  const uniqueIds = [...new Set(certificationIds)];
  const valid = await db.certification.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true },
  });
  if (valid.length !== uniqueIds.length) {
    return { ok: false, reason: "One or more certifications no longer exist." };
  }

  await setAdminCertifications({
    adminId,
    certificationIds: uniqueIds,
    actor: {
      actorId: roleResult.id,
      actorLabel: certificationActorLabel(session?.user ?? {}),
    },
  });
  revalidatePath("/admin/team");
  revalidatePath("/admin/projects");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Per-project required-certification declaration
// ---------------------------------------------------------------------------

export async function setProjectCertificationRequirementsAction(
  projectId: string,
  certificationIds: string[]
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const authResult = await requireActiveSession(() => null);
  if (!authResult || !("id" in authResult)) return { ok: false, reason: "unauthorized" };
  const user = authResult;
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { id: true, ownerId: true, slug: true },
  });
  if (!project || !(await requireProjectAccess(user, projectId, () => null))) {
    return { ok: false, reason: "unauthorized" };
  }
  const session = await auth();

  const uniqueIds = [...new Set(certificationIds)];
  const valid = await db.certification.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true },
  });
  if (valid.length !== uniqueIds.length) {
    return { ok: false, reason: "One or more certifications no longer exist." };
  }

  await setProjectCertificationRequirements({
    projectId,
    certificationIds: uniqueIds,
    actor: {
      actorId: user.id,
      actorLabel: certificationActorLabel(session?.user ?? {}),
    },
  });
  revalidatePath("/admin/projects");
  revalidatePath(`/admin/projects/${project.slug}/edit`);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Session Types — org_owner only
// ---------------------------------------------------------------------------

export async function createSessionTypeAction(
  name: string,
  description?: string,
  classification?: "STANDARD" | "FEEDBACK"
): Promise<
  | { ok: true; id: string; name: string; description: string; classification: string; isActive: boolean }
  | { ok: false; reason: string }
> {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const auditActor = { actorId: actor.id, actorLabel: session?.user?.name || session?.user?.email || "Unknown" };
  if (!name?.trim()) {
    return { ok: false, reason: "Name is required." };
  }
  try {
    const record = await dataCreateSessionType({
      name,
      description,
      classification,
      ...auditActor,
    });
    revalidatePath("/admin/session-types");
    return { ok: true, ...record };
  } catch (e: any) {
    if (e?.code === "P2002") {
      return { ok: false, reason: "A session type with that name already exists." };
    }
    throw e;
  }
}

/**
 * Changing between Standard and Feedback changes who sees interviewers' names in
 * projects that already use the type, so that has to be confirmed first.
 */
export async function updateSessionTypeAction(
  id: string,
  name: string,
  description?: string,
  classification?: "STANDARD" | "FEEDBACK",
  privacyConfirmed = false
): Promise<
  | { ok: true; id: string; name: string; description: string; classification: string; isActive: boolean; defaults: SessionTypeDefaults | null }
  | { ok: false; reason: string; use?: { projects: number; sessions: number } }
> {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const auditActor = { actorId: actor.id, actorLabel: session?.user?.name || session?.user?.email || "Unknown" };
  if (!name?.trim()) {
    return { ok: false, reason: "Name is required." };
  }
  if (classification && privacyConfirmed !== true) {
    const current = await db.sessionType.findUnique({ where: { id }, select: { classification: true } });
    if (current && current.classification !== classification) {
      return { ok: false, reason: "confirm_privacy", use: await sessionTypeUse(id) };
    }
  }
  try {
    const updated = await dataUpdateSessionType(id, {
      name,
      description,
      classification,
      ...auditActor,
    });
    if (!updated) {
      return { ok: false, reason: "Session type not found." };
    }
    revalidatePath("/admin/session-types");
    return { ok: true, ...updated };
  } catch (e: any) {
    if (e?.code === "P2002") return { ok: false, reason: "A session type with that name already exists." };
    throw e;
  }
}

/** Saves what choosing this type fills in on the project form. Projects that exist never change. */
export async function saveSessionTypeDefaultsAction(
  id: string,
  defaults: SessionTypeDefaults
): Promise<{ ok: true; defaults: SessionTypeDefaults | null } | { ok: false; reason: string; errors?: DefaultsErrors }> {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  const { name } = await namedActor(actor);
  const result = await saveSessionTypeDefaults(String(id), defaults, { actorId: actor.id, actorLabel: name });
  if (result.ok) revalidatePath("/admin/session-types");
  return result;
}

export async function deleteSessionTypeAction(
  id: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const deleted = await dataSoftDeleteSessionType(id, { actorId: actor.id, actorLabel: session?.user?.name || session?.user?.email || "Unknown" });
  if (!deleted) {
    return { ok: false, reason: "Session type not found or already deactivated." };
  }
  revalidatePath("/admin/session-types");
  return { ok: true };
}

export async function reactivateSessionTypeAction(
  id: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await activeActorForRoles(["org_owner"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  const session = await auth();
  const reactivated = await dataReactivateSessionType(id, { actorId: actor.id, actorLabel: session?.user?.name || session?.user?.email || "Unknown" });
  if (!reactivated) {
    return { ok: false, reason: "Session type not found or already active." };
  }
  revalidatePath("/admin/session-types");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Zoom account pool — super_admin / org_owner only
// ---------------------------------------------------------------------------

export async function createZoomAccountAction(input: {
  label: string;
  zoomUserId: string;
  zoomEmail: string;
}): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const actor = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  if (!input.label?.trim() || !input.zoomUserId?.trim() || !input.zoomEmail?.trim()) {
    return { ok: false, reason: "All fields are required." };
  }
  try {
    const account = await createZoomAccount({
      label: input.label.trim(),
      zoomUserId: input.zoomUserId.trim(),
      zoomEmail: input.zoomEmail.trim().toLowerCase(),
    });
    revalidatePath("/admin/zoom-pool");
    return { ok: true, id: account.id };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { ok: false, reason: "A pool account with that Zoom user ID or email already exists." };
    }
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function setZoomAccountActiveAction(
  id: string,
  isActive: boolean
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  try {
    await setZoomAccountActive(id, isActive);
    revalidatePath("/admin/zoom-pool");
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function deleteZoomAccountAction(
  id: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  const bookings = await db.booking.count({ where: { zoomAccountId: id } });
  if (bookings > 0) {
    return { ok: false, reason: "This account has booking history — disable it instead of deleting." };
  }
  try {
    await deleteZoomAccount(id);
    revalidatePath("/admin/zoom-pool");
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function syncZoomPoolAction(): Promise<
  { ok: true; synced: number } | { ok: false; reason: string }
> {
  const actor = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!actor) return { ok: false, reason: "unauthorized" };
  if (!zoomPoolConfigured()) {
    return { ok: false, reason: "Zoom Server-to-Server app is not configured (missing ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET)." };
  }
  try {
    const users = await listZoomPoolUsers(getZoomPoolCredentials());
    const synced = await syncZoomAccountsFromDirectory(users);
    revalidatePath("/admin/zoom-pool");
    return { ok: true, synced };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function getZoomPoolStatusAction(): Promise<{
  configured: boolean;
  accountCount: number;
  activeCount: number;
}> {
  const actor = await activeActorForRoles(["org_owner", "super_admin"]);
  if (!actor) throw new Error("Unauthorized");
  const accounts = await listZoomPoolAccounts();
  return {
    configured: zoomPoolConfigured(),
    accountCount: accounts.length,
    activeCount: accounts.filter((a) => a.isActive).length,
  };
}

export async function updateNotificationPreferencesAction(enabled: boolean): Promise<{ ok: boolean; reason?: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };
  try {
    await db.admin.update({
      where: { id: actor.id },
      data: { notifyOnBooking: enabled },
    });
    revalidatePath("/admin/settings");
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Unknown error" };
  }
}

export async function updateMyTimezoneAction(timezone: string): Promise<{ ok: boolean; reason?: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };
  if (!isValidTimeZone(timezone)) return { ok: false, reason: TIMEZONE_ERROR };
  await db.admin.update({ where: { id: actor.id }, data: { timezone } });
  revalidatePath("/admin", "layout");
  return { ok: true };
}

export async function getFilteredAvailabilityAction(
  projectId: string,
  participantEmail: string,
): Promise<Record<string, string[]>> {
  const { getConsolidatedAvailability } = await import("@/lib/data/availability");
  return getConsolidatedAvailability(projectId, { participantEmail });
}

export async function getManageLinkAction(
  bookingId: string,
): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return { ok: false, reason: "unauthorized" };

  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      projectId: true,
      participantEmail: true,
    },
  });
  if (!booking) return { ok: false, reason: "not_found" };
  const access = await requireBookingAccess(actor, bookingId, () => null);
  if (!access || !("id" in access)) return { ok: false, reason: "unauthorized" };

  const assignedAdmin = await db.projectAdmin.findFirst({
    where: { projectId: booking.projectId, adminId: actor.id, admin: { isActive: true } },
    select: { id: true },
  });
  if (!assignedAdmin) return { ok: false, reason: "unauthorized" };

  const session = await auth();
  const email = session?.user?.email;
  if (!email) return { ok: false, reason: "unauthorized" };

  const { signManageAdminToken } = await import("@/lib/manage-token");
  const token = signManageAdminToken(bookingId, email);
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
  return { ok: true, url: `${baseUrl}/manage/${bookingId}?token=${encodeURIComponent(token)}` };
}
