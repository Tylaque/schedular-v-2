import { Resend } from "resend";
import { getEmailLogo, LOGO_SELECT } from "@/lib/data/project-logo";
import { renderWithLogo } from "@/lib/email-logo";
import { db, isSerializationConflict } from "@/lib/db";
import { recordAudit } from "@/lib/data/audit";
import { getActiveTemplate, renderTemplate } from "@/lib/data/templates";
import { logNotification } from "@/lib/data/notifications";
import { stripHtml } from "@/lib/html-to-text";
import { createBooking } from "@/lib/data/bookings";
import { log } from "@/lib/log";
import { sendIntegrationFailureAlert } from "@/lib/data/monitoring-alerts";
import { bookingRefusal } from "@/lib/data/project-deletion";
import type { BookingRefusal } from "@/lib/data/project-deletion";
import type { Prisma } from "@prisma/client";
import { signWaitlistClaimToken } from "@/lib/waitlist-claim-token";
import { sessionFields } from "@/lib/session-email";
import { isValidTimeZone, ownZone } from "@/lib/timezone";
import { getEmailFrom, getEmailReplyTo } from "@/lib/email-config";
import { checkAnswers, saveRecords } from "@/lib/data/consent";
import type { ConsentAnswers, ConsentRefusal } from "@/lib/consent";

export async function joinWaitlist(input: {
  projectId: string;
  name: string;
  email: string;
  dateKey?: string;
  time?: string;
  timezone?: string;
  consent?: ConsentAnswers;
}, { askedBy = "participant" }: { askedBy?: "participant" | "team" } = {}): Promise<{ ok: true; id: string } | { ok: false; reason: BookingRefusal | ConsentRefusal }> {
  const refusal = await bookingRefusal(input.projectId);
  if (refusal) return { ok: false, reason: refusal };

  const created = await db.$transaction(async (tx) => {
    // Recording is asked when they take a place. So are the terms, if the team added them.
    const consent = await checkAnswers(tx, {
      projectId: input.projectId, email: input.email, answers: input.consent, askedBy, known: false, termsOnly: true,
    });
    if ("refused" in consent) return consent;
    const entry = await tx.waitlistEntry.create({
      data: {
        projectId: input.projectId,
        name: input.name,
        email: input.email,
        dateKey: input.dateKey ?? null,
        time: input.time ?? null,
        timezone: input.timezone && isValidTimeZone(input.timezone) ? input.timezone : null,
        status: "waiting",
      },
    });
    await saveRecords(tx, {
      projectId: input.projectId, waitlistEntryId: entry.id, name: input.name, email: input.email, source: "waitlist",
    }, consent.records);
    return entry;
  });
  if ("refused" in created) return { ok: false, reason: created.refused };
  const entry = created;

  await db.participant.upsert({
    where: {
      projectId_email: {
        projectId: input.projectId,
        email: input.email,
      },
    },
    update: { name: input.name, status: "waitlisted" },
    create: {
      projectId: input.projectId,
      name: input.name,
      email: input.email,
      status: "waitlisted",
    },
  });

  recordAudit({
    action: "waitlist_joined",
    actorType: "participant",
    actorLabel: input.name,
    entityType: "WaitlistEntry",
    entityId: entry.id,
    projectId: input.projectId,
    afterState: { name: input.name, email: input.email, dateKey: input.dateKey, time: input.time },
  }).catch(() => {});

  return { ok: true, id: entry.id };
}

export async function getWaitlistEntry(entryId: string) {
  return db.waitlistEntry.findUnique({
    where: { id: entryId },
    include: { project: { select: { name: true, company: true, durationMinutes: true, timezone: true, status: true, deletedAt: true, logo: { select: LOGO_SELECT } } } },
  });
}

// When a slot becomes unavailable (booked/filled), any outstanding held offer
// for that exact slot is rescinded back to "waiting" so it can no longer be
// claimed after the fact and stays in line for the next opening.
export async function rescindOffersForSlot(
  projectId: string,
  dateKey: string,
  time: string,
  client?: Prisma.TransactionClient
): Promise<number> {
  const tx = client ?? db;
  const res = await tx.waitlistEntry.updateMany({
    where: { projectId, dateKey, time, status: "offered" },
    data: { status: "waiting", offeredAt: null, expiresAt: null },
  });
  return res.count;
}

export async function listWaitlistForProject(projectId: string) {
  return db.waitlistEntry.findMany({
    where: { projectId },
    orderBy: { createdAt: "asc" },
  });
}

export async function expireStaleOffers() {
  const stale = await db.waitlistEntry.findMany({
    where: { status: "offered", expiresAt: { lt: new Date() }, project: { deletedAt: null } },
    select: { id: true, projectId: true, dateKey: true, time: true },
  });
  if (stale.length === 0) return;

  await db.waitlistEntry.updateMany({
    where: { id: { in: stale.map((s) => s.id) } },
    data: { status: "expired" },
  });

  // Cascade: offer the freed slot to the next person in line
  const seen = new Set<string>();
  for (const s of stale) {
    if (!s.dateKey || !s.time) continue;
    const key = `${s.projectId}|${s.dateKey}|${s.time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await offerNextWaitlistEntry(s.projectId, s.dateKey, s.time);
  }
}

export async function offerNextWaitlistEntry(
  projectId: string,
  dateKey: string,
  time: string
) {
  // Nobody could claim the offer, so people keep their place in the queue.
  if (await bookingRefusal(projectId)) return null;

  const exactMatch = await db.waitlistEntry.findFirst({
    where: { projectId, dateKey, time, status: "waiting" },
    orderBy: { createdAt: "asc" },
  });

  // Preference order: exact date+time, then date-without-time, then fully
  // dateless (a date-agnostic "any future opening" request).
  const entry =
    exactMatch ??
    (await db.waitlistEntry.findFirst({
      where: { projectId, dateKey, time: null, status: "waiting" },
      orderBy: { createdAt: "asc" },
    })) ??
    (await db.waitlistEntry.findFirst({
      where: { projectId, dateKey: null, status: "waiting" },
      orderBy: { createdAt: "asc" },
    }));

  if (!entry) return null;

  const offerExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const claimToken = signWaitlistClaimToken(entry.id, offerExpiresAt);
  const updated = await db.waitlistEntry.update({
    where: { id: entry.id },
    data: {
      status: "offered",
      dateKey,
      time: time,
      offeredAt: new Date(),
      expiresAt: offerExpiresAt,
    },
  });

  try {
    const project = await db.project.findUnique({ where: { id: projectId }, select: { name: true, company: true, timezone: true } });
    const template = await getActiveTemplate("waitlist_offer", projectId);
    const ctx = {
      participant_name: entry.name,
      project_name: project?.name ?? "",
      company_name: project?.company ?? "",
      ...sessionFields({ dateKey, time }, project?.timezone ?? "UTC", ownZone(entry.timezone, project?.timezone ?? "UTC")),
      booking_link: `${process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000"}/waitlist/claim/${entry.id}?token=${encodeURIComponent(claimToken)}`,
      company_logo: "",
      admin_name: "",
      meeting_link: "",
    };
    const rendered = renderWithLogo(template, ctx, await getEmailLogo(projectId));
    const resendApiKey = process.env.RESEND_API_KEY ?? "";
    if (!resendApiKey) {
      await logNotification({
        templateId: template.id,
        category: "waitlist_offer",
        projectId,
        recipientEmail: entry.email,
        recipientRole: "participant",
        subject: rendered.subject,
        renderedBody: rendered.bodyHtml,
        status: "failed",
      });
      return updated;
    }
    const resend = new Resend(resendApiKey);
    try {
      const result = await resend.emails.send({
        from: getEmailFrom(),
        replyTo: getEmailReplyTo(),
        to: entry.email,
        subject: rendered.subject,
        html: rendered.bodyHtml,
        text: stripHtml(rendered.bodyHtml),
      });
      if (result.error || !result.data?.id) {
        throw new Error(result.error?.message ?? "Resend did not return an email id");
      }
      await logNotification({
        templateId: template.id,
        category: "waitlist_offer",
        projectId,
        recipientEmail: entry.email,
        recipientRole: "participant",
        subject: rendered.subject,
        renderedBody: rendered.bodyHtml,
        status: "sent",
      });
    } catch (sendErr) {
      log("error", "email", "Waitlist offer email send failed", {
        projectId,
        entryId: entry.id,
        recipientEmail: entry.email,
        error: String(sendErr),
      });
      sendIntegrationFailureAlert({
        projectId,
        bookingId: entry.id,
        failureType: "email_send_failed",
        detail: `Waitlist offer to ${entry.email} failed: ${String(sendErr)}`,
      }).catch(() => {});
      await logNotification({
        templateId: template.id,
        category: "waitlist_offer",
        projectId,
        recipientEmail: entry.email,
        recipientRole: "participant",
        subject: rendered.subject,
        renderedBody: rendered.bodyHtml,
        status: "failed",
      }).catch(() => {});
    }
  } catch (err) {
    log("error", "email", "Failed to send waitlist offer notification", {
      projectId,
      entryId: entry.id,
      error: String(err),
    });
  }

  return updated;
}

export async function claimWaitlistOffer(
  entryId: string, tokenExpiresAtMs: number, timezone?: string,
  { consent, askedBy }: { consent?: ConsentAnswers; askedBy?: "participant" | "team" } = {},
) {
  const now = new Date();
  let entry;
  try {
    entry = await db.$transaction(async (tx) => {
      const current = await tx.waitlistEntry.findUnique({ where: { id: entryId } });
      if (!current || current.status !== "offered" || !current.expiresAt) return null;
      if (current.expiresAt.getTime() !== tokenExpiresAtMs || current.expiresAt <= now) {
        if (current.expiresAt <= now) {
          await tx.waitlistEntry.updateMany({ where: { id: entryId, status: "offered" }, data: { status: "expired" } });
        }
        return null;
      }

      // Reserve the one-shot offer inside the transaction before creating a
      // booking. A concurrent claim sees the changed status and cannot proceed.
      const reserved = await tx.waitlistEntry.updateMany({
        where: { id: entryId, status: "offered", expiresAt: current.expiresAt },
        data: { status: "claimed" },
      });
      return reserved.count === 1 ? current : null;
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (!isSerializationConflict(error)) throw error;
    entry = null;
  }

  if (!entry) return { ok: false as const, reason: "offer_expired" as const };

  if (!entry.dateKey || !entry.time) {
    await db.waitlistEntry.updateMany({ where: { id: entryId, status: "claimed", claimedBookingId: null }, data: { status: "offered" } });
    return { ok: false as const, reason: "offer_expired" as const };
  }

  let result;
  try {
    result = await createBooking({
      projectId: entry.projectId,
      dateKey: entry.dateKey,
      time: entry.time,
      participantName: entry.name,
      participantEmail: entry.email,
      participantTimezone: timezone && isValidTimeZone(timezone) ? timezone : entry.timezone,
      consent,
    }, { noEmailLimit: true, askedBy, source: "waitlist_claim" });
  } catch (error) {
    await db.waitlistEntry.updateMany({ where: { id: entryId, status: "claimed", claimedBookingId: null }, data: { status: "offered" } });
    throw error;
  }

  if (result.ok) {
    await db.waitlistEntry.updateMany({
      where: { id: entryId, status: "claimed", claimedBookingId: null },
      data: { status: "claimed", claimedBookingId: result.booking.id },
    });
  } else if (result.reason === "project_unavailable") {
    await db.waitlistEntry.updateMany({
      where: { id: entryId, status: "claimed", claimedBookingId: null },
      data: { status: "waiting", offeredAt: null, expiresAt: null },
    });
  } else if (result.reason === "slot_full") {
    await db.waitlistEntry.updateMany({ where: { id: entryId, status: "claimed", claimedBookingId: null }, data: { status: "expired" } });
  } else {
    // Includes a project that isn't taking bookings: the offer stays open, so it
    // works again if the project is reactivated before it expires.
    await db.waitlistEntry.updateMany({ where: { id: entryId, status: "claimed", claimedBookingId: null }, data: { status: "offered" } });
  }

  return result;
}
