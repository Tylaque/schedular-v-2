import { db } from "@/lib/db";
import { recordAudit } from "@/lib/data/audit";
import { expireStaleOffers } from "@/lib/data/waitlist";
import { getParticipantBookingCount } from "@/lib/data/bookings";
import { busyWindow, datesAround, hoursToWindows, isCovered, overlapsAny, windowFrom, type Window } from "@/lib/time-windows";
import { localTimeExists, ownZone, sessionStartMs, todayKeyIn } from "@/lib/timezone";

export async function setAdminAvailabilityBulk(
  projectId: string,
  adminId: string,
  entries: { dateKey: string; time: string; selected: boolean }[]
): Promise<void> {
  // Legacy: kept for backward compatibility. New code should use
  // setAdminRangesForDate from availability-ranges.ts instead.
  await db.$transaction(async (tx) => {
    for (const entry of entries) {
      if (entry.selected) {
        await tx.adminAvailability.upsert({
          where: {
            projectId_adminId_dateKey_time: {
              projectId,
              adminId,
              dateKey: entry.dateKey,
              time: entry.time,
            },
          },
          create: {
            projectId,
            adminId,
            dateKey: entry.dateKey,
            time: entry.time,
          },
          update: {},
        });
      } else {
        await tx.adminAvailability.deleteMany({
          where: {
            projectId,
            adminId,
            dateKey: entry.dateKey,
            time: entry.time,
          },
        });
      }
    }
  });

  // Audit: non-blocking, outside transaction
  const selectedCount = entries.filter((e) => e.selected).length;
  recordAudit({
    action: "admin_availability_submitted",
    actorType: "admin",
    actorId: adminId,
    actorLabel: "System Admin",
    entityType: "AdminAvailability",
    entityId: `${projectId}|${adminId}`,
    projectId,
    afterState: { entriesCount: entries.length, selectedCount },
  }).catch(() => {});
}

/**
 * Compute bookable slots for a project using the new unified range model.
 *
 * Instead of reading from the old per-project AdminAvailability table, this
 * iterates over the project's assigned admins, loads their global availability
 * ranges, and generates candidate time slots within each admin's declared
 * free time, compared as real moments so timezones can differ. A slot is bookable if:
 *  - At least one assigned admin has a range covering it (via isAdminAvailableForSlot)
 *  - The slot's current booking count is below sessionCapacity
 *  - No waitlist offer is pending for that slot
 */
export async function getConsolidatedAvailability(
  projectId: string,
  opts?: { participantEmail?: string; lockToAdminId?: string },
): Promise<Record<string, string[]>> {
  // Fire-and-forget: expire stale waitlist offers in the background.
  // This is maintenance work — a participant loading the booking page
  // should not wait for it. If it fails, it retries on the next render.
  expireStaleOffers().catch(() => {});

  const _debug = !!process.env.AVAIL_DEBUG;

  // ── Phase 1: all queries that only need projectId (input) ──────────
  const _t0 = performance.now();
  const [project, projectAdmins, requiredCerts, bookingCounts, offeredSlots] = await Promise.all([
    db.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: {
        sessionCapacity: true,
        durationMinutes: true,
        dailyStart: true,
        dailyEnd: true,
        includeWeekends: true,
        availabilityPeriodDays: true,
        maxSessionsPerAdminPerDay: true,
        bufferMinutes: true,
        minNoticeHours: true,
        timezone: true,
        maxBookingsPerParticipant: true,
      },
    }),
    db.projectAdmin.findMany({
      where: {
        projectId,
        admin: { isActive: true },
        ...(opts?.lockToAdminId ? { adminId: opts.lockToAdminId } : {}),
      },
      select: { adminId: true, admin: { select: { timezone: true } } },
    }),
    db.projectCertificationRequirement.findMany({
      where: { projectId },
      select: { certificationId: true },
    }),
    db.booking.groupBy({
      by: ["dateKey", "time"],
      where: { projectId, status: "confirmed" },
      _count: { id: true },
    }),
    db.waitlistEntry.findMany({
      where: { projectId, status: "offered", dateKey: { not: null }, time: { not: null } },
      select: { dateKey: true, time: true },
    }),
  ]);
  if (_debug) console.log(`[avail:perf] Phase 1 (5 parallel queries): ${(performance.now() - _t0).toFixed(0)}ms`);
  if (!project) return {};

  if (opts?.participantEmail && project.maxBookingsPerParticipant != null) {
    const count = await getParticipantBookingCount(projectId, opts.participantEmail);
    if (count >= project.maxBookingsPerParticipant) return {};
  }

  // Get all ACTIVE admins assigned to this project.
  const adminIds = projectAdmins.map((pa) => pa.adminId);
  if (adminIds.length === 0) return {};

  // ── Phase 2: certification gate (needs adminIds from Phase 1) ──────
  const _t1 = performance.now();
  const certifiedIds: string[] = [];
  if (requiredCerts.length === 0) {
    certifiedIds.push(...adminIds);
  } else {
    const requiredIds = new Set(requiredCerts.map((r) => r.certificationId));
    const heldRows = await db.adminCertification.findMany({
      where: { adminId: { in: adminIds }, certificationId: { in: [...requiredIds] } },
      select: { adminId: true, certificationId: true },
    });
    const heldByAdmin = new Map<string, Set<string>>();
    for (const row of heldRows) {
      if (!heldByAdmin.has(row.adminId)) heldByAdmin.set(row.adminId, new Set());
      heldByAdmin.get(row.adminId)!.add(row.certificationId);
    }
    for (const adminId of adminIds) {
      const held = heldByAdmin.get(adminId);
      if (held && requiredIds.size === [...requiredIds].filter((id) => held.has(id)).length) {
        certifiedIds.push(adminId);
      }
    }
  }
  if (_debug) console.log(`[avail:perf] Phase 2 (cert gate): ${(performance.now() - _t1).toFixed(0)}ms`);
  if (certifiedIds.length === 0) return {};

  // Determine the date window, starting from today where the project is
  const fromDate = todayKeyIn(project.timezone);
  const endDate = new Date(fromDate + "T00:00:00Z");
  endDate.setUTCDate(endDate.getUTCDate() + project.availabilityPeriodDays);
  const toDate = fmtDate(endDate);

  // Generate candidate time slots from project's dailyStart/dailyEnd/duration
  const startMin = parseTime(project.dailyStart);
  const endMin = parseTime(project.dailyEnd);
  const step = project.durationMinutes;

  // ── Phase 3: data-heavy queries that need certifiedIds ─────────────
  const _t2 = performance.now();
  const [allRanges, adminBookings] = await Promise.all([
    db.adminAvailabilityRange.findMany({
      where: {
        adminId: { in: certifiedIds },
        dateKey: datesAround(fromDate, toDate),
      },
    }),
    db.booking.findMany({
      where: {
        adminId: { in: certifiedIds },
        dateKey: datesAround(fromDate, toDate),
        status: "confirmed",
      },
      select: {
        dateKey: true,
        time: true,
        adminId: true,
        projectId: true,
        project: { select: { timezone: true, durationMinutes: true, bufferMinutes: true } },
      },
    }),
  ]);
  if (_debug) console.log(`[avail:perf] Phase 3 (2 parallel queries): ${(performance.now() - _t2).toFixed(0)}ms (${adminBookings.length} bookings)`);

  // ── Build in-memory indexes ────────────────────────────────────────
  const fullMap: Record<string, number> = {};
  for (const bc of bookingCounts) {
    fullMap[`${bc.dateKey}|${bc.time}`] = bc._count.id;
  }

  const offeredSet = new Set(offeredSlots.map((s) => `${s.dateKey}|${s.time}`));

  const zoneOf = new Map(projectAdmins.map((pa) => [pa.adminId, ownZone(pa.admin.timezone, project.timezone)]));
  const interviewers = certifiedIds.map((adminId) => ({
    adminId,
    free: hoursToWindows(allRanges.filter((r) => r.adminId === adminId), zoneOf.get(adminId)!),
    busy: [] as Window[],
  }));
  const busyOf = new Map(interviewers.map((i) => [i.adminId, i.busy]));

  const dailyCounts: Record<string, Record<string, number>> = {};
  for (const b of adminBookings) {
    busyOf.get(b.adminId)?.push(busyWindow(b));
    if (b.projectId === projectId) {
      if (!dailyCounts[b.dateKey]) dailyCounts[b.dateKey] = {};
      dailyCounts[b.dateKey][b.adminId] = (dailyCounts[b.dateKey][b.adminId] ?? 0) + 1;
    }
  }

  // ── Slot generation: purely in-memory ──────────────────────────────
  const map: Record<string, string[]> = {};
  const d = new Date(fromDate + "T00:00:00Z");
  const endD = new Date(toDate + "T00:00:00Z");

  while (d <= endD) {
    const day = d.getUTCDay();
    if (project.includeWeekends || (day !== 0 && day !== 6)) {
      const dateKey = fmtDate(d);
      const dayAdminCounts = dailyCounts[dateKey] ?? {};

      for (let m = startMin; m + step <= endMin; m += step) {
        const time = formatTime(m);
        const key = `${dateKey}|${time}`;

        const count = fullMap[key] ?? 0;
        if (count >= project.sessionCapacity) continue;
        if (offeredSet.has(key)) continue;

        // Min-notice gate: hide slots that fall within the project's notice window.
        // Uses the same IANA-timezone-aware calculation as the booking-time check
        // in createBooking (bookings.ts).
        const startMs = sessionStartMs(dateKey, time, project.timezone);
        if ((startMs - Date.now()) / 3600000 < project.minNoticeHours) continue;
        if (!localTimeExists(dateKey, time, project.timezone)) continue;

        const slotBookable = interviewers.some(({ adminId, free, busy }) =>
          isCovered(free, windowFrom(startMs, step)) &&
          (dayAdminCounts[adminId] ?? 0) < project.maxSessionsPerAdminPerDay &&
          !overlapsAny(busy, windowFrom(startMs, step + project.bufferMinutes)));

        if (slotBookable) {
          if (!map[dateKey]) map[dateKey] = [];
          map[dateKey].push(time);
        }
      }
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }

  if (_debug) console.log(`[avail:perf] TOTAL: ${(performance.now() - _t0).toFixed(0)}ms`);
  return map;
}

function parseTime(s: string): number {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
}

function formatTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${m < 10 ? "0" : ""}${m}`;
}

function fmtDate(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Default booking window for a project: from today to today +
 * availabilityPeriodDays (inclusive dateKeys), matching the window used by
 * getConsolidatedAvailability.
 */
export function bookingDateWindow(availabilityPeriodDays: number): { fromDate: string; toDate: string } {
  const now = new Date();
  const fromDate = fmtDate(now);
  const end = new Date(now);
  end.setDate(end.getDate() + availabilityPeriodDays);
  return { fromDate, toDate: fmtDate(end) };
}

export type RangeSlotCounts = {
  total: number;
  byAdmin: Record<string, number>;
};

/**
 * Count bookable slots derived from the unified AdminAvailabilityRange model
 * for one project over an inclusive date range.
 *
 * Reuses the same qualification and grid rules as getConsolidatedAvailability
 * (assigned + active + certified admins; dailyStart→dailyEnd at
 * durationMinutes steps, honoring includeWeekends), but counts every grid
 * slot covered by at least one qualified admin's range — WITHOUT
 * sessionCapacity or waitlist filtering, so "total slots offered" stays
 * independent of bookings already landed.
 *
 * Returns the project-wide union total plus per-admin counts.
 */
export async function countRangeSlots(opts: {
  projectId: string;
  fromDate: string;
  toDate: string;
}): Promise<RangeSlotCounts> {
  const project = await db.project.findUnique({
    where: { id: opts.projectId },
    select: {
      dailyStart: true,
      dailyEnd: true,
      durationMinutes: true,
      includeWeekends: true,
      timezone: true,
    },
  });
  if (!project) return { total: 0, byAdmin: {} };

  const projectAdmins = await db.projectAdmin.findMany({
    where: { projectId: opts.projectId, admin: { isActive: true } },
    select: { adminId: true, admin: { select: { timezone: true } } },
  });

  const requiredCerts2 = await db.projectCertificationRequirement.findMany({
    where: { projectId: opts.projectId },
    select: { certificationId: true },
  });
  const qualifiedIds: string[] = [];
  if (requiredCerts2.length === 0) {
    qualifiedIds.push(...projectAdmins.map((pa) => pa.adminId));
  } else {
    const requiredIds = new Set(requiredCerts2.map((r) => r.certificationId));
    const heldRows = await db.adminCertification.findMany({
      where: { adminId: { in: projectAdmins.map((pa) => pa.adminId) }, certificationId: { in: [...requiredIds] } },
      select: { adminId: true, certificationId: true },
    });
    const heldByAdmin = new Map<string, Set<string>>();
    for (const row of heldRows) {
      if (!heldByAdmin.has(row.adminId)) heldByAdmin.set(row.adminId, new Set());
      heldByAdmin.get(row.adminId)!.add(row.certificationId);
    }
    for (const pa of projectAdmins) {
      const held = heldByAdmin.get(pa.adminId);
      if (held && requiredIds.size === [...requiredIds].filter((id) => held.has(id)).length) {
        qualifiedIds.push(pa.adminId);
      }
    }
  }
  if (qualifiedIds.length === 0) return { total: 0, byAdmin: {} };

  const ranges = await db.adminAvailabilityRange.findMany({
    where: {
      adminId: { in: qualifiedIds },
      dateKey: datesAround(opts.fromDate, opts.toDate),
    },
    select: { adminId: true, dateKey: true, startTime: true, endTime: true },
  });

  const zoneOf = new Map(projectAdmins.map((pa) => [pa.adminId, ownZone(pa.admin.timezone, project.timezone)]));
  const freeByAdmin = qualifiedIds.map((adminId) => ({
    adminId,
    free: hoursToWindows(ranges.filter((r) => r.adminId === adminId), zoneOf.get(adminId)!),
  }));

  const startMin = parseTime(project.dailyStart);
  const endMin = parseTime(project.dailyEnd);
  const step = project.durationMinutes;
  const byAdmin: Record<string, number> = {};
  for (const id of qualifiedIds) byAdmin[id] = 0;
  let total = 0;

  const d = new Date(`${opts.fromDate}T00:00:00Z`);
  const endD = new Date(`${opts.toDate}T00:00:00Z`);
  while (d <= endD) {
    const day = d.getUTCDay();
    if (project.includeWeekends || (day !== 0 && day !== 6)) {
      const dateKey = fmtDate(d);
      for (let m = startMin; m + step <= endMin; m += step) {
        const slot = windowFrom(sessionStartMs(dateKey, formatTime(m), project.timezone), step);
        let anyCovered = false;
        for (const { adminId, free } of freeByAdmin) {
          if (isCovered(free, slot)) {
            byAdmin[adminId] += 1;
            anyCovered = true;
          }
        }
        if (anyCovered) total += 1;
      }
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }

  return { total, byAdmin };
}
