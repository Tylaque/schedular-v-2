import { db } from "@/lib/db";
import { DEMO_SLUG } from "@/lib/demo";
import { hoursUntilSession } from "@/lib/slotHelpers";
import { projectNameMatches } from "@/lib/project-name-match";
import { isTakingBookings } from "@/lib/project-booking";
import type { Prisma } from "@prisma/client";

// Deleting a project only marks it: the row and everything attached to it stay
// in the database, so it can always be restored. Everyday lookups must add
// `deletedAt: null`; Reports and the audit log deliberately do not.

/** Name for places that still show deleted projects (Reports, audit log). */
export function projectLabel(project: { name: string; deletedAt: Date | null }): string {
  return project.deletedAt ? `${project.name} (deleted)` : project.name;
}

/**
 * What to do with a booking link whose address isn't a live project's slug.
 * Older emails used the project's id in its place.
 */
export async function resolveBookingLink(slugOrId: string): Promise<{ slug: string } | "deleted" | null> {
  const project = await db.project.findFirst({
    where: { OR: [{ slug: slugOrId }, { id: slugOrId }] },
    select: { slug: true, deletedAt: true },
  });
  if (!project) return null;
  return project.deletedAt ? "deleted" : { slug: project.slug };
}

/**
 * Call inside any transaction that creates a booking. Holds a shared lock on
 * the project until commit, so a deletion waits for the booking (and then sees
 * it), or the booking waits for the deletion (and is then refused).
 */
export async function lockLiveProject(tx: Prisma.TransactionClient, projectId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ deleted: boolean }[]>`
    SELECT ("deletedAt" IS NOT NULL) AS deleted FROM "Project" WHERE "id" = ${projectId} FOR SHARE`;
  return rows.length === 1 && !rows[0].deleted;
}

export type BookingRefusal = "project_unavailable" | "project_not_accepting";

/** Why a project can't take a new booking or waitlist entry, or null if it can. */
export async function bookingRefusal(
  projectId: string,
  client: Prisma.TransactionClient = db
): Promise<BookingRefusal | null> {
  const project = await client.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: { status: true },
  });
  if (!project) return "project_unavailable";
  return isTakingBookings(project) ? null : "project_not_accepting";
}

/** Confirmed bookings that have not finished yet, including one in progress. */
export async function countUpcomingBookings(
  client: Prisma.TransactionClient,
  project: { id: string; timezone: string; durationMinutes: number },
  only: Prisma.BookingWhereInput = {}
): Promise<number> {
  // Two days back safely covers every timezone and sessions running past midnight.
  const from = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const bookings = await client.booking.findMany({
    where: { ...only, projectId: project.id, status: "confirmed", dateKey: { gte: from } },
    select: { dateKey: true, time: true },
  });
  return bookings.filter(
    (b) => hoursUntilSession(b.dateKey, b.time, project.timezone) + project.durationMinutes / 60 > 0
  ).length;
}

export type DeletionBlocker = "not_found" | "demo_project" | "upcoming_bookings";
export type DeletionCheck = { ok: true } | { ok: false; reason: DeletionBlocker; upcoming?: number };

async function checkDeletable(client: Prisma.TransactionClient, projectId: string) {
  const project = await client.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: { id: true, slug: true, name: true, timezone: true, durationMinutes: true },
  });
  if (!project) return { project: null, check: { ok: false, reason: "not_found" } as DeletionCheck };
  if (project.slug === DEMO_SLUG) return { project, check: { ok: false, reason: "demo_project" } as DeletionCheck };
  const upcoming = await countUpcomingBookings(client, project);
  if (upcoming > 0) {
    return { project, check: { ok: false, reason: "upcoming_bookings", upcoming } as DeletionCheck };
  }
  return { project, check: { ok: true } as DeletionCheck };
}

export async function previewProjectDeletion(projectId: string): Promise<DeletionCheck> {
  return (await checkDeletable(db, projectId)).check;
}

type Actor = { id: string; label: string };

export async function deleteProject(
  projectId: string,
  typedName: string,
  actor: Actor
): Promise<{ ok: true } | { ok: false; reason: DeletionBlocker | "name_mismatch"; upcoming?: number }> {
  return db.$transaction(async (tx) => {
    // Waits for bookings being made right now; see lockLiveProject.
    await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;
    const { project, check } = await checkDeletable(tx, projectId);
    if (!check.ok) return check;
    if (!project || !projectNameMatches(typedName, project.name)) {
      return { ok: false as const, reason: "name_mismatch" as const };
    }

    const deletedAt = new Date();
    await tx.project.update({ where: { id: projectId }, data: { deletedAt, deletedBy: actor.id } });
    // Withdraw open offers; those people keep their place in the queue.
    const withdrawn = await tx.waitlistEntry.updateMany({
      where: { projectId, status: "offered" },
      data: { status: "waiting", offeredAt: null, expiresAt: null },
    });
    await tx.auditLog.create({
      data: {
        action: "project_deleted", actorType: "org_owner", actorId: actor.id, actorLabel: actor.label,
        entityType: "Project", entityId: projectId, projectId,
        beforeState: { name: project.name, deletedAt: null },
        afterState: { name: project.name, deletedAt: deletedAt.toISOString(), waitlistOffersWithdrawn: withdrawn.count },
      },
    });
    return { ok: true as const };
  }, { maxWait: 5000, timeout: 15000 });
}

export async function restoreProject(
  projectId: string,
  actor: Actor
): Promise<{ ok: true } | { ok: false; reason: "not_found" }> {
  return db.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, deletedAt: { not: null } },
      select: { name: true, deletedAt: true },
    });
    if (!project) return { ok: false as const, reason: "not_found" as const };
    // Status is left as it was; nothing is sent.
    const restored = await tx.project.updateMany({
      where: { id: projectId, deletedAt: { not: null } },
      data: { deletedAt: null, deletedBy: null },
    });
    if (restored.count === 0) return { ok: false as const, reason: "not_found" as const };
    await tx.auditLog.create({
      data: {
        action: "project_restored", actorType: "org_owner", actorId: actor.id, actorLabel: actor.label,
        entityType: "Project", entityId: projectId, projectId,
        beforeState: { name: project.name, deletedAt: project.deletedAt!.toISOString() },
        afterState: { name: project.name, deletedAt: null },
      },
    });
    return { ok: true as const };
  });
}

export async function countDeletedProjects(): Promise<number> {
  return db.project.count({ where: { deletedAt: { not: null } } });
}

export async function listDeletedProjects() {
  const projects = await db.project.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
    select: {
      id: true, name: true, company: true, status: true, deletedAt: true, deletedBy: true,
      brandingLogoInitial: true, brandingPrimaryColor: true,
      _count: { select: { bookings: true, participants: true } },
    },
  });
  const ids = [...new Set(projects.map((p) => p.deletedBy).filter((id): id is string => !!id))];
  const people = await db.admin.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  const names = new Map(people.map((a) => [a.id, a.name]));
  return projects.map((p) => ({ ...p, deletedByName: (p.deletedBy && names.get(p.deletedBy)) || "Unknown" }));
}
