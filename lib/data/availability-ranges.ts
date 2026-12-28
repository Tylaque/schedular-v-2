import { db } from "@/lib/db";
import { busyWindow, datesAround, hoursToWindows, isCovered, overlapsAny, windowFrom, type Window } from "@/lib/time-windows";
import { formatClock, localAt, localTimeExists, ownZone, sessionStartMs } from "@/lib/timezone";
import { DEMO_STAFF_IDS } from "@/lib/demo";
import type { Prisma } from "@prisma/client";

function parseMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function formatTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${m < 10 ? "0" : ""}${m}`;
}

/**
 * Validate that a set of ranges for a single day are internally consistent:
 * - startTime < endTime for each range
 * - No overlaps between ranges
 * Returns null if valid, or a descriptive error string if not.
 */
function validateRanges(ranges: { startTime: string; endTime: string }[]): string | null {
  const isTime = (t: unknown) => typeof t === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(t);
  for (let i = 0; i < ranges.length; i++) {
    // "24:00" is midnight at the end of the day.
    if (!isTime(ranges[i].startTime) || !(isTime(ranges[i].endTime) || ranges[i].endTime === "24:00")) {
      return `Range ${i + 1}: choose a start and end time.`;
    }
    const s = parseMinutes(ranges[i].startTime);
    const e = parseMinutes(ranges[i].endTime);
    if (s >= e) {
      return `Range ${i + 1}: the start time must be before the end time.`;
    }
  }

  // Sort by startTime and check for overlaps
  const sorted = [...ranges]
    .map((r) => ({ s: parseMinutes(r.startTime), e: parseMinutes(r.endTime), startTime: r.startTime, endTime: r.endTime }))
    .sort((a, b) => a.s - b.s);

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].s < sorted[i - 1].e) {
      return `Two ranges overlap: ${formatClock(sorted[i - 1].startTime)}–${formatClock(sorted[i - 1].endTime)} and ${formatClock(sorted[i].startTime)}–${formatClock(sorted[i].endTime)}.`;
    }
  }

  return null;
}

/**
 * Get all ranges for an admin within a date window (inclusive).
 */
export async function getAdminRanges(
  adminId: string,
  fromDate: string,
  toDate: string
) {
  return db.adminAvailabilityRange.findMany({
    where: {
      adminId,
      dateKey: { gte: fromDate, lte: toDate },
    },
    orderBy: [{ dateKey: "asc" }, { startTime: "asc" }],
  });
}

/**
 * Get ranges for a single date.
 */
export async function getAdminRangesForDate(adminId: string, dateKey: string) {
  return db.adminAvailabilityRange.findMany({
    where: { adminId, dateKey },
    orderBy: { startTime: "asc" },
  });
}

/**
 * Replace ALL ranges for this admin on this date with the given set.
 * Validates ranges don't overlap and startTime < endTime before writing.
 */
export async function setAdminRangesForDate(
  adminId: string,
  dateKey: string,
  ranges: { startTime: string; endTime: string }[]
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const validationError = validateRanges(ranges);
  if (validationError) {
    return { ok: false, reason: validationError };
  }

  await db.$transaction(async (tx) => {
    await tx.adminAvailabilityRange.deleteMany({
      where: { adminId, dateKey },
    });

    if (ranges.length > 0) {
      await tx.adminAvailabilityRange.createMany({
        data: ranges.map((r) => ({
          adminId,
          dateKey,
          startTime: r.startTime,
          endTime: r.endTime,
        })),
      });
    }
  });

  return { ok: true };
}

/**
 * THE core cross-project matching function.
 *
 * Returns true if this admin's stored hours fully contain the slot, compared as
 * real moments. Hours are in the admin's own timezone, or in the project's
 * timezone when they haven't chosen one. `dateKey` is the slot's project date.
 */
export async function isAdminAvailableForSlot(
  adminId: string,
  slot: Window,
  dateKey: string,
  projectTimezone: string,
  client: Prisma.TransactionClient = db
): Promise<boolean> {
  const admin = await client.admin.findUnique({
    where: { id: adminId },
    select: { timezone: true, availabilityRanges: { where: { dateKey: datesAround(dateKey) } } },
  });
  if (!admin) return false;
  return isCovered(hoursToWindows(admin.availabilityRanges, ownZone(admin.timezone, projectTimezone)), slot);
}

export type TeamAvailabilityResult = {
  adminId: string;
  adminName: string;
  /** The timezone their hours are in, or null for each project's own. */
  timezone: string | null;
  projectNames: string[];
  projectIds: string[];
  ranges: { dateKey: string; startTime: string; endTime: string }[];
};

/**
 * Aggregates real AdminAvailabilityRange data for associates within scope.
 *
 * - super_admin scope (scopeToOwnerId set): only associates assigned to
 *   projects THIS super_admin owns.
 * - org_owner scope (scopeToOwnerId undefined): ALL associates' (and all
 *   super_admins' own) submitted availability, system-wide.
 *
 * Optional filters narrow by associate and/or project, and by date window
 * (inclusive dateKey range). Associates with no availability in the window
 * are excluded.
 */
export async function getTeamAvailability(
  scopeToOwnerId: string | undefined,
  filters: { adminId?: string; projectId?: string; fromDate: string; toDate: string }
): Promise<TeamAvailabilityResult[]> {
  const where: Prisma.AdminWhereInput = {};
  const projectWhere: Prisma.ProjectWhereInput = {};
  if (scopeToOwnerId || filters.projectId) projectWhere.deletedAt = null;
  if (scopeToOwnerId) {
    projectWhere.ownerId = scopeToOwnerId;
  } else if (!filters.projectId) {
    where.id = { notIn: DEMO_STAFF_IDS };
  }
  if (filters.projectId) {
    projectWhere.id = filters.projectId;
  }
  if (Object.keys(projectWhere).length > 0) {
    where.projectAssignments = {
      some: { project: projectWhere },
    };
  }
  if (filters.adminId) {
    where.id = filters.adminId;
  }
  where.availabilityRanges = {
    some: { dateKey: { gte: filters.fromDate, lte: filters.toDate } },
  };

  const admins = await db.admin.findMany({
    where,
    select: {
      id: true,
      name: true,
      timezone: true,
      projectAssignments: {
        where: { project: { deletedAt: null, ...(scopeToOwnerId ? { ownerId: scopeToOwnerId } : {}) } },
        select: { project: { select: { name: true, id: true } } },
        orderBy: { createdAt: "asc" },
      },
      availabilityRanges: {
        where: { dateKey: { gte: filters.fromDate, lte: filters.toDate } },
        select: { dateKey: true, startTime: true, endTime: true },
        orderBy: [{ dateKey: "asc" }, { startTime: "asc" }],
      },
    },
    orderBy: { name: "asc" },
  });

  return admins.map((a) => ({
    adminId: a.id,
    adminName: a.name,
    timezone: a.timezone,
    projectNames: a.projectAssignments.map((pa) => pa.project.name),
    projectIds: a.projectAssignments.map((pa) => pa.project.id),
    ranges: a.availabilityRanges.map((r) => ({
      dateKey: r.dateKey,
      startTime: r.startTime,
      endTime: r.endTime,
    })),
  }));
}

export type CapacitySlotInfo = {
  dateKey: string;
  startTime: string;
  endTime: string;
  capacity: {
    totalSlots: number;
    bookableSlots: number;
    bookedSlots: number;
  };
  bookableTimes: string[];
};

/**
 * Extended team availability with remaining-capacity information.
 *
 * For each admin's declared range on each date, computes which sub-slots
 * are still bookable across ALL the admin's assigned projects. Reuses
 * the same conflict/capacity math as getConsolidatedAvailability.
 */
export async function getTeamAvailabilityWithCapacity(
  scopeToOwnerId: string | undefined,
  filters: { adminId?: string; projectId?: string; fromDate: string; toDate: string }
): Promise<(TeamAvailabilityResult & { capacity: CapacitySlotInfo[] })[]> {
  const base = await getTeamAvailability(scopeToOwnerId, filters);

  if (base.length === 0) return [];

  const adminIds = base.map((b) => b.adminId);

  // Fetch all assigned projects for these admins with their settings
  const adminProjectRows = await db.projectAdmin.findMany({
    where: {
      adminId: { in: adminIds },
      project: { deletedAt: null, ...(scopeToOwnerId ? { ownerId: scopeToOwnerId } : {}) },
    },
    select: {
      adminId: true,
      project: {
        select: {
          id: true,
          dailyStart: true,
          dailyEnd: true,
          durationMinutes: true,
          bufferMinutes: true,
          sessionCapacity: true,
          maxSessionsPerAdminPerDay: true,
          includeWeekends: true,
          timezone: true,
          minNoticeHours: true,
        },
      },
    },
  });

  // Build per-admin project map
  const projectsByAdmin = new Map<string, typeof adminProjectRows>();
  for (const row of adminProjectRows) {
    const list = projectsByAdmin.get(row.adminId) ?? [];
    list.push(row);
    projectsByAdmin.set(row.adminId, list);
  }

  // Fetch all existing bookings for these admins in the date range
  const bookings = await db.booking.findMany({
    where: {
      adminId: { in: adminIds },
      dateKey: datesAround(filters.fromDate, filters.toDate),
      status: "confirmed",
    },
    select: {
      adminId: true,
      projectId: true,
      dateKey: true,
      time: true,
      project: { select: { timezone: true, durationMinutes: true, bufferMinutes: true, sessionCapacity: true } },
    },
  });

  const bookingsByAdmin = new Map<string, typeof bookings>();
  for (const bk of bookings) {
    const list = bookingsByAdmin.get(bk.adminId) ?? [];
    list.push(bk);
    bookingsByAdmin.set(bk.adminId, list);
  }

  return base.map((entry) => {
    const adminProjects = projectsByAdmin.get(entry.adminId) ?? [];
    const capacity: CapacitySlotInfo[] = [];
    const adminBookings = bookingsByAdmin.get(entry.adminId) ?? [];
    const busy = adminBookings.map(busyWindow);

    for (const range of entry.ranges) {
      const rangeStart = parseMinutes(range.startTime);
      const rangeEnd = parseMinutes(range.endTime);

      // Determine the slot step: use the minimum durationMinutes across all assigned projects
      const durations = adminProjects.map((ap) => ap.project.durationMinutes);
      const step = durations.length > 0 ? Math.min(...durations) : 30;

      const bookableTimes: string[] = [];
      const totalSlots = Math.max(0, Math.floor((rangeEnd - rangeStart) / step));

      for (let m = rangeStart; m + step <= rangeEnd; m += step) {
        const time = formatTime(m);

        // Check if at least one project accepts this slot
        let slotBookable = false;
        for (const ap of adminProjects) {
          const proj = ap.project;

          // The same moment on the project's own calendar and clock.
          const hoursZone = ownZone(entry.timezone, proj.timezone);
          if (!localTimeExists(range.dateKey, time, hoursZone)) continue;
          const startMs = sessionStartMs(range.dateKey, time, hoursZone);
          const local = localAt(startMs, proj.timezone);
          const localMin = parseMinutes(local.time);

          // Check the slot fits within the project's daily hours
          const projStart = parseMinutes(proj.dailyStart);
          const projEnd = parseMinutes(proj.dailyEnd);
          if (!(projStart <= localMin && localMin + step <= projEnd)) continue;

          // Weekend check
          if (!proj.includeWeekends) {
            const [y, mo, d] = local.dateKey.split("-").map(Number);
            const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
            if (dow === 0 || dow === 6) continue;
          }

          // Min-notice gate
          if ((startMs - Date.now()) / 3600000 < proj.minNoticeHours) continue;

          // Daily cap: count confirmed bookings for this admin+project+date
          const projDayBookings = adminBookings.filter((bk) => bk.projectId === proj.id && bk.dateKey === local.dateKey);
          if (projDayBookings.length >= proj.maxSessionsPerAdminPerDay) continue;

          // Session capacity: count confirmed bookings for this project+slot
          const slotBookings = projDayBookings.filter((bk) => bk.time === local.time);
          if (slotBookings.length >= proj.sessionCapacity) continue;

          // Conflict check with existing bookings
          if (overlapsAny(busy, windowFrom(startMs, step + proj.bufferMinutes))) continue;

          slotBookable = true;
          break;
        }

        if (slotBookable) {
          bookableTimes.push(time);
        }
      }

      capacity.push({
        dateKey: range.dateKey,
        startTime: range.startTime,
        endTime: range.endTime,
        capacity: {
          totalSlots,
          bookableSlots: bookableTimes.length,
          bookedSlots: totalSlots - bookableTimes.length,
        },
        bookableTimes,
      });
    }

    return { ...entry, capacity };
  });
}
