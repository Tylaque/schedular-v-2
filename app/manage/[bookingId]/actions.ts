"use server";

import { db } from "@/lib/db";
import { getEmailLogo } from "@/lib/data/project-logo";
import { renderWithLogo } from "@/lib/email-logo";
import { isDemoProjectId } from "@/lib/demo";
import { renderDemoVisitorEmail } from "@/lib/email-extras";
import { cancelBooking, rescheduleBookingTime } from "@/lib/data/bookings";
import { agreeToTerms } from "@/lib/data/consent";
import { setRecordingPermission } from "@/lib/data/recording";
import { hoursUntilSession } from "@/lib/slotHelpers";
import { isValidTimeZone } from "@/lib/timezone";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { networkLimitReached } from "@/lib/public-limit";
import { checkRateLimit, checkRateLimitForIpAndAccount, getClientIp } from "@/lib/rate-limit";
import { signManageAdminToken, signManageToken } from "@/lib/manage-token";
import { createVerificationPin, verifyPin } from "@/lib/pin";
import { getActiveTemplate } from "@/lib/data/templates";
import { renderTemplate } from "@/lib/template-utils";
import { Resend } from "resend";
import { auth } from "@/auth";
import { requireActiveSession, requireBookingAccess } from "@/lib/authz";
import { verifyManageToken } from "@/lib/manage-token";
import { getEmailFrom, getEmailReplyTo } from "@/lib/email-config";
import { logNotification } from "@/lib/data/notifications";

async function getBookingWithProject(bookingId: string) {
  return db.booking.findFirst({
    where: { id: bookingId, project: { deletedAt: null } },
    select: { id: true, adminId: true, projectId: true, dateKey: true, time: true, participantEmail: true, project: { select: { timezone: true, selfServiceWindowHours: true } } },
  });
}

async function authorizeManageMutation(bookingId: string, token?: string) {
  const booking = await getBookingWithProject(bookingId);
  if (!booking) throw new Error("Booking not found");

  if (token) {
    const verified = verifyManageToken(token);
    if (!verified || verified.bookingId !== bookingId) throw new Error("Unauthorized");
    if (verified.scope === "p") {
      if (verified.email !== booking.participantEmail.toLowerCase().trim()) throw new Error("Unauthorized");
      return { booking, actorType: "participant" as const, actorLabel: "Self-service" };
    }

    const actor = await requireActiveSession(() => null);
    if (!actor || !("id" in actor)) throw new Error("Unauthorized");
    const admin = await db.admin.findUnique({ where: { id: actor.id }, select: { email: true } });
    if (!admin || verified.email !== admin.email.toLowerCase().trim()) throw new Error("Unauthorized");
    const access = await requireBookingAccess(actor, bookingId, () => null);
    if (!access || !("id" in access)) throw new Error("Forbidden");
    return { booking, actorType: "admin" as const, actorLabel: admin.email };
  }

  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) throw new Error("Unauthorized");
  const access = await requireBookingAccess(actor, bookingId, () => null);
  if (!access || !("id" in access)) throw new Error("Forbidden");
  const admin = await db.admin.findUnique({ where: { id: actor.id }, select: { email: true } });
  return { booking, actorType: "admin" as const, actorLabel: admin?.email ?? actor.id };
}

async function assertSelfServiceWindow(bookingId: string) {
  const b = await getBookingWithProject(bookingId);
  if (!b) throw new Error("Booking not found");
  const hoursLeft = hoursUntilSession(b.dateKey, b.time, b.project.timezone);
  if (hoursLeft < b.project.selfServiceWindowHours) {
    throw new Error("The self-service window has closed — changes must be made by an admin");
  }
}

export async function requestManagePin(
  bookingId: string,
  email: string
): Promise<{ sent: true } | { sent: false; error: string }> {
  const hdrs = await headers();
  const ip = getClientIp(hdrs);
  if (!checkRateLimitForIpAndAccount("manage-pin-request", ip, email, 10, 15 * 60 * 1000)) {
    return { sent: false, error: "Too many attempts. Please try again later." };
  }

  const booking = await db.booking.findFirst({
    where: { id: bookingId, project: { deletedAt: null } },
    select: {
      participantEmail: true,
      participantName: true,
      projectId: true,
      project: { select: { name: true, company: true } },
    },
  });
  if (!booking) {
    return { sent: false, error: "Booking not found." };
  }
  if (booking.participantEmail.toLowerCase().trim() !== email.toLowerCase().trim()) {
    return { sent: false, error: "Email does not match our records." };
  }

  let pin: string;
  try {
    const result = await createVerificationPin(bookingId, booking.participantEmail);
    pin = result.pin;
  } catch (err) {
    console.error("[pin] Failed to create verification pin:", err);
    return { sent: false, error: "Failed to generate verification code. Please try again." };
  }

  // Send PIN email
  let pinTemplateId: string | undefined;
  let pinSubject = "Verification code";
  try {
    const template = await getActiveTemplate("verification_pin", booking.projectId);
    if (!template) {
      console.error("[pin] No active verification_pin template found for project:", booking.projectId);
      return { sent: false, error: "Email template not configured. Please contact support." };
    }
    const ctx = {
      participant_name: booking.participantName,
      project_name: booking.project.name ?? "",
      company_name: booking.project.company ?? "",
      pin,
    };
    const rendered = renderWithLogo(
      template, ctx, await getEmailLogo(booking.projectId), isDemoProjectId(booking.projectId) ? renderDemoVisitorEmail : renderTemplate);
    pinTemplateId = template.id;
    pinSubject = rendered.subject;
    const resend = new Resend(process.env.RESEND_API_KEY ?? "");
    const { error } = await resend.emails.send({
      from: getEmailFrom(),
      replyTo: getEmailReplyTo(),
      to: booking.participantEmail,
      subject: rendered.subject,
      html: rendered.bodyHtml,
    });
    if (error) {
      console.error("[pin] Resend API error:", error);
      await logNotification({
        templateId: pinTemplateId,
        category: "verification_pin",
        projectId: booking.projectId,
        recipientEmail: booking.participantEmail,
        recipientRole: "participant",
        subject: pinSubject,
        renderedBody: `Failed to send: ${error.message ?? "Resend returned an error"}`,
        status: "failed",
      }).catch((logError) => console.error("[pin] Failed to log notification failure:", logError));
      return { sent: false, error: "Failed to send verification email. Please try again." };
    }
  } catch (err) {
    console.error("[pin] Failed to send PIN email:", err);
    await logNotification({
      templateId: pinTemplateId,
      category: "verification_pin",
      projectId: booking.projectId,
      recipientEmail: booking.participantEmail,
      recipientRole: "participant",
      subject: pinSubject,
      renderedBody: `Failed to send: ${err instanceof Error ? err.message : String(err)}`,
      status: "failed",
    }).catch((logError) => console.error("[pin] Failed to log notification failure:", logError));
    return { sent: false, error: "Failed to send verification email. Please try again." };
  }

  return { sent: true };
}

export async function verifyManagePin(
  bookingId: string,
  email: string,
  pin: string
): Promise<{ verified: true; token: string } | { verified: false; error: string }> {
  const hdrs = await headers();
  const ip = getClientIp(hdrs);
  if (!checkRateLimitForIpAndAccount("manage-pin-verify", ip, email, 10, 15 * 60 * 1000)) {
    return { verified: false, error: "Too many attempts. Please try again later." };
  }

  const booking = await db.booking.findFirst({
    where: { id: bookingId, project: { deletedAt: null } },
    select: { participantEmail: true },
  });
  if (!booking) {
    return { verified: false, error: "Booking not found." };
  }
  if (booking.participantEmail.toLowerCase().trim() !== email.toLowerCase().trim()) {
    return { verified: false, error: "Email does not match our records." };
  }

  const result = await verifyPin(bookingId, booking.participantEmail, pin);
  if (!result.ok) {
    const errors: Record<string, string> = {
      not_found: "No verification code found. Please request a new one.",
      expired: "This code has expired. Please request a new one.",
      too_many_attempts: "Too many failed attempts. Please request a new code.",
      wrong_pin: "Incorrect code. Please try again.",
    };
    return { verified: false, error: errors[result.reason] };
  }

  return { verified: true, token: signManageToken(bookingId, booking.participantEmail) };
}

/** `cancelled` is false if the booking was already cancelled or moved, so nothing changed. */
export async function participantCancelAction(bookingId: string, token?: string): Promise<{ cancelled: boolean; reason?: "rate_limited" }> {
  if (await networkLimitReached("manage-cancel")) return { cancelled: false, reason: "rate_limited" };

  const access = await authorizeManageMutation(bookingId, token);

  await assertSelfServiceWindow(bookingId);
  const cancelled = await cancelBooking(bookingId, { actorType: access.actorType, actorLabel: access.actorLabel });
  try {
    revalidatePath(`/manage/${bookingId}`);
  } catch (err) {
    console.error("Failed to revalidate manage page after participant cancel:", err);
  }
  return { cancelled: cancelled !== null };
}

/** Remembers the timezone a participant wants their session shown in. The session itself doesn't move. */
export async function saveParticipantTimezoneAction(bookingId: string, timezone: string, token: string): Promise<{ ok: boolean }> {
  const hdrs = await headers();
  if (!checkRateLimit(`manage-timezone:${getClientIp(hdrs)}`, 30, 15 * 60 * 1000)) return { ok: false };
  if (!token || !isValidTimeZone(timezone)) return { ok: false };
  let access: Awaited<ReturnType<typeof authorizeManageMutation>>;
  try {
    access = await authorizeManageMutation(bookingId, token);
  } catch {
    return { ok: false };
  }
  if (access.actorType !== "participant") return { ok: false };
  await db.booking.update({ where: { id: bookingId }, data: { participantTimezone: timezone } });
  return { ok: true };
}

type AnswerResult = { ok: true } | { ok: false; reason: "expired" | "rate_limited" | "wording_changed" | "changed" };

/** Only the participant can answer, using the link they opened with the code from their email. */
async function answerRefused(bookingId: string, token: string): Promise<"expired" | "rate_limited" | null> {
  const access = token ? await authorizeManageMutation(bookingId, token).catch(() => null) : null;
  if (access?.actorType !== "participant") return "expired";
  return checkRateLimit(`manage-answer:${bookingId}`, 20, 15 * 60 * 1000) ? null : "rate_limited";
}

export async function agreeToTermsAction(bookingId: string, termsId: string, token: string): Promise<AnswerResult> {
  const refused = await answerRefused(bookingId, token);
  if (refused) return { ok: false, reason: refused };
  return agreeToTerms(bookingId, String(termsId));
}

/** Works at any time, including after the session. */
export async function setRecordingPermissionAction(
  bookingId: string, allow: boolean, textId: string | undefined, token: string
): Promise<AnswerResult> {
  const refused = await answerRefused(bookingId, token);
  if (refused) return { ok: false, reason: refused };
  return setRecordingPermission(bookingId, allow === true, textId);
}

export async function participantRescheduleAction(
  bookingId: string,
  newDateKey: string,
  newTime: string,
  token?: string,
  timezone?: string
): Promise<{ ok: true; newBookingId: string; token: string } | { ok: false; reason: string }> {
  if (await networkLimitReached("manage-reschedule")) return { ok: false, reason: "rate_limited" };

  let access: Awaited<ReturnType<typeof authorizeManageMutation>>;
  try {
    access = await authorizeManageMutation(bookingId, token);
  } catch {
    return { ok: false, reason: "Unauthorized — email verification required." };
  }

  await assertSelfServiceWindow(bookingId);

  // Read the project's lockRescheduleToOriginalAdmin setting
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { project: { select: { lockRescheduleToOriginalAdmin: true } } },
  });
  const keepSameAdmin = booking?.project.lockRescheduleToOriginalAdmin ?? true;

  const result = await rescheduleBookingTime(bookingId, newDateKey, newTime, {
    keepSameAdminIfPossible: keepSameAdmin,
    actor: { actorType: access.actorType, actorLabel: access.actorLabel },
    // An admin moving the session doesn't change how the participant sees it.
    participantTimezone: access.actorType === "participant" ? timezone : undefined,
  });
  if (result.ok) {
    const newBooking = await db.booking.findUnique({
      where: { id: result.newBooking.id },
      select: { participantEmail: true },
    });
    if (!newBooking) return { ok: false, reason: "not_found" };
    try {
      revalidatePath(`/manage/${bookingId}`);
      revalidatePath(`/manage/${result.newBooking.id}`);
    } catch (err) {
      console.error("Failed to revalidate manage pages after participant reschedule:", err);
    }
    // Admins keep an admin link, so they can still move the booking again.
    const newToken = access.actorType === "admin"
      ? signManageAdminToken(result.newBooking.id, access.actorLabel)
      : signManageToken(result.newBooking.id, newBooking.participantEmail);
    return { ok: true, newBookingId: result.newBooking.id, token: newToken };
  }
  return result;
}
