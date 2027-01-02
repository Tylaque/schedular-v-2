import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { countUpcomingBookings } from "@/lib/data/project-deletion";
import { checkDefaults, hasDefaults, type DefaultsErrors, type SessionTypeDefaults } from "@/lib/session-type-defaults";
import { recordAudit } from "@/lib/data/audit";
import type { SessionTypeClassification } from "@prisma/client";

export type SessionTypeRecord = {
  id: string;
  name: string;
  description: string;
  classification: SessionTypeClassification;
  isActive: boolean;
  /** What choosing this type fills in on the project form. Null when nothing is set. */
  defaults: SessionTypeDefaults | null;
};

const TYPE_SELECT = { id: true, name: true, description: true, classification: true, isActive: true, defaults: true } as const;
type TypeRow = Prisma.SessionTypeGetPayload<{ select: typeof TYPE_SELECT }>;

/** Certifications deleted since are left out, and Feedback types never let participants choose. */
function toRecord(row: TypeRow, certifications: Set<string>): SessionTypeRecord {
  if (!row.defaults) return { ...row, defaults: null };
  const { sessionTypeId: _id, updatedAt: _at, ...saved } = row.defaults;
  const defaults: SessionTypeDefaults = {
    ...saved,
    certificationIds: saved.certificationIds.filter((id) => certifications.has(id)),
    assignmentMode: row.classification === "FEEDBACK" && saved.assignmentMode === "PARTICIPANT_CHOICE" ? null : saved.assignmentMode,
  };
  return { ...row, defaults: hasDefaults(defaults) ? defaults : null };
}

async function certificationIds(): Promise<Set<string>> {
  return new Set((await db.certification.findMany({ select: { id: true } })).map((c) => c.id));
}

export type ActorInfo = {
  actorId: string;
  actorLabel: string;
};

/**
 * Idempotent seed: ensures the three starting session types exist.
 * Safe to call multiple times — uses upsert with fixed IDs.
 */
export async function ensureSeedSessionTypes(): Promise<void> {
  const seeds = [
    { id: "seed_session_interview", name: "Interview", description: "Standard interview session", classification: "STANDARD" as const },
    { id: "seed_session_feedback", name: "Feedback", description: "Feedback and review session", classification: "FEEDBACK" as const },
    { id: "seed_session_coaching", name: "Coaching", description: "Coaching and mentoring session", classification: "STANDARD" as const },
  ];
  for (const s of seeds) {
    const saved = await db.sessionType.upsert({
      where: { id: s.id },
      create: { id: s.id, name: s.name, description: s.description, classification: s.classification, isActive: true },
      update: {},
    });
    if (saved.classification === s.classification) continue;
    // Types made before Standard and Feedback existed all start as Standard, so
    // they are put right here, unless someone chose the setting themselves.
    const chosen = await db.auditLog.findFirst({
      where: {
        entityType: "SessionType", entityId: s.id, action: "session_type_updated",
        afterState: { path: ["classification"], equals: saved.classification },
      },
      select: { id: true },
    });
    if (!chosen) await db.sessionType.update({ where: { id: s.id }, data: { classification: s.classification } });
  }
}

export async function listSessionTypes(): Promise<SessionTypeRecord[]> {
  return (await listAllSessionTypes()).filter((t) => t.isActive);
}

export async function listAllSessionTypes(): Promise<SessionTypeRecord[]> {
  const [rows, certifications] = await Promise.all([
    db.sessionType.findMany({ orderBy: { name: "asc" }, select: TYPE_SELECT }),
    certificationIds(),
  ]);
  return rows.map((row) => toRecord(row, certifications));
}

/** What changing a type between Standard and Feedback reaches: projects using it, and sessions still to come. */
export async function sessionTypeUse(id: string): Promise<{ projects: number; sessions: number }> {
  const [projects, booked] = await Promise.all([
    db.project.count({ where: { defaultSessionTypeId: id, deletedAt: null } }),
    db.project.findMany({
      where: {
        deletedAt: null,
        bookings: { some: { status: "confirmed", OR: [{ sessionTypeId: id }, { sessionTypeId: null, project: { defaultSessionTypeId: id } }] } },
      },
      select: { id: true, timezone: true, durationMinutes: true, defaultSessionTypeId: true },
    }),
  ]);
  const counts = await Promise.all(booked.map((p) =>
    countUpcomingBookings(db, p, { OR: [{ sessionTypeId: id }, ...(p.defaultSessionTypeId === id ? [{ sessionTypeId: null }] : [])] })));
  return { projects, sessions: counts.reduce((a, b) => a + b, 0) };
}

/** Saves a type's default settings, or clears them when nothing is set. Projects that exist never change. */
export async function saveSessionTypeDefaults(id: string, input: unknown, actor: ActorInfo):
  Promise<{ ok: true; defaults: SessionTypeDefaults | null } | { ok: false; reason: "not_found" | "check"; errors?: DefaultsErrors }> {
  const row = await db.sessionType.findUnique({ where: { id }, select: TYPE_SELECT });
  if (!row || !row.isActive) return { ok: false, reason: "not_found" };
  const checked = checkDefaults(input, row.classification);
  if (!checked.ok) return { ok: false, reason: "check", errors: checked.errors };
  const certifications = await certificationIds();
  const before = toRecord(row, certifications).defaults;
  const value = { ...checked.value, certificationIds: checked.value.certificationIds.filter((c) => certifications.has(c)) };
  const defaults = hasDefaults(value) ? value : null;
  if (defaults) await db.sessionTypeDefaults.upsert({ where: { sessionTypeId: id }, create: { sessionTypeId: id, ...defaults }, update: defaults });
  else await db.sessionTypeDefaults.deleteMany({ where: { sessionTypeId: id } });
  if (JSON.stringify(before) !== JSON.stringify(defaults)) {
    await recordAudit({
      action: "session_type_updated", actorType: "admin", actorId: actor.actorId, actorLabel: actor.actorLabel,
      entityType: "SessionType", entityId: id, beforeState: { defaults: before }, afterState: { defaults },
    });
  }
  return { ok: true, defaults };
}

export async function createSessionType(
  input: { name: string; description?: string; classification?: SessionTypeClassification } & Partial<ActorInfo>
): Promise<SessionTypeRecord> {
  const name = input.name.trim();
  const description = input.description?.trim() ?? "";
  const classification = input.classification ?? "STANDARD";
  const sessionType = await db.sessionType.create({
    data: { name, description, classification, isActive: true },
    select: TYPE_SELECT,
  });
  if (input.actorId) {
    await recordAudit({
      action: "session_type_created",
      actorType: "admin",
      actorId: input.actorId,
      actorLabel: input.actorLabel ?? "System Admin",
      entityType: "SessionType",
      entityId: sessionType.id,
      afterState: { name, description, classification },
    });
  }
  return toRecord(sessionType, new Set());
}

export async function updateSessionType(
  id: string,
  input: { name: string; description?: string; classification?: SessionTypeClassification } & Partial<ActorInfo>
): Promise<SessionTypeRecord | null> {
  const before = await db.sessionType.findUnique({
    where: { id },
    select: { name: true, description: true, classification: true, isActive: true },
  });
  if (!before || !before.isActive) return null;

  const name = input.name.trim();
  const description = input.description?.trim() ?? "";
  const classification = input.classification ?? before.classification;
  const sessionType = await db.sessionType.update({
    where: { id },
    data: { name, description, classification },
    select: TYPE_SELECT,
  });
  if (input.actorId) {
    await recordAudit({
      action: "session_type_updated",
      actorType: "admin",
      actorId: input.actorId,
      actorLabel: input.actorLabel ?? "System Admin",
      entityType: "SessionType",
      entityId: id,
      beforeState: before,
      afterState: { name, description, classification },
    });
  }
  return toRecord(sessionType, await certificationIds());
}

/**
 * Soft-delete a session type. Sets isActive = false.
 * Historical bookings referencing this type are unaffected —
 * they retain the sessionTypeName snapshot.
 */
export async function softDeleteSessionType(
  id: string,
  actor?: ActorInfo
): Promise<boolean> {
  const before = await db.sessionType.findUnique({
    where: { id },
    select: { id: true, name: true, description: true, classification: true, isActive: true },
  });
  if (!before || !before.isActive) return false;

  await db.sessionType.update({
    where: { id },
    data: { isActive: false },
  });
  if (actor) {
    await recordAudit({
      action: "session_type_deleted",
      actorType: "admin",
      actorId: actor.actorId,
      actorLabel: actor.actorLabel,
      entityType: "SessionType",
      entityId: id,
      beforeState: before,
    });
  }
  return true;
}

/**
 * Reactivate a soft-deleted session type. Sets isActive = true.
 */
export async function reactivateSessionType(
  id: string,
  actor?: ActorInfo
): Promise<boolean> {
  const before = await db.sessionType.findUnique({
    where: { id },
    select: { id: true, name: true, description: true, classification: true, isActive: true },
  });
  if (!before || before.isActive) return false;

  await db.sessionType.update({
    where: { id },
    data: { isActive: true },
  });
  if (actor) {
    await recordAudit({
      action: "session_type_updated",
      actorType: "admin",
      actorId: actor.actorId,
      actorLabel: actor.actorLabel,
      entityType: "SessionType",
      entityId: id,
      beforeState: before,
      afterState: { ...before, isActive: true },
    });
  }
  return true;
}

/**
 * Resolve the display name for a booking's session type.
 *
 * Priority:
 * 1. Booking.sessionTypeName — historical snapshot (survives rename/delete)
 * 2. Booking.sessionType.name — current name if relation exists
 * 3. Project.defaultSessionType.name — project's current default
 * 4. null — no type assigned anywhere
 */
export function resolveSessionTypeName(booking: {
  sessionTypeName?: string | null;
  sessionType?: { name: string } | null;
  project?: { defaultSessionType?: { name: string } | null } | null;
}): string | null {
  if (booking.sessionTypeName) return booking.sessionTypeName;
  if (booking.sessionType?.name) return booking.sessionType.name;
  if (booking.project?.defaultSessionType?.name) return booking.project.defaultSessionType.name;
  return null;
}

/**
 * Whether participants must not see who the interviewer is, as "Feedback" types promise.
 *
 * Bookings made before the type was saved in full have only its name, and ones
 * that were moved lost even that, so those are looked up by name, then on the
 * booking they were moved from, then on the project.
 */
export async function hidesInterviewer(bookingId: string): Promise<boolean> {
  let id: string | null = bookingId;
  let projectHides = false;
  while (id) {
    const booking: {
      sessionTypeName: string | null;
      rescheduledFromId: string | null;
      sessionType: { classification: SessionTypeClassification } | null;
      project: { defaultSessionType: { classification: SessionTypeClassification } | null };
    } | null = await db.booking.findUnique({
      where: { id },
      select: {
        sessionTypeName: true,
        rescheduledFromId: true,
        sessionType: { select: { classification: true } },
        project: { select: { defaultSessionType: { select: { classification: true } } } },
      },
    });
    if (!booking) break;
    const type = booking.sessionType ?? (booking.sessionTypeName
      ? await db.sessionType.findUnique({ where: { name: booking.sessionTypeName }, select: { classification: true } })
      : null);
    if (type) return type.classification === "FEEDBACK";
    projectHides = booking.project.defaultSessionType?.classification === "FEEDBACK";
    id = booking.rescheduledFromId;
  }
  return projectHides;
}
