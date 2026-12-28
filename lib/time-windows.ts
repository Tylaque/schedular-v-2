// Interviewers' hours and sessions as real moments, so they can be compared
// across timezones and across midnight.
import { sessionStartMs } from "@/lib/timezone";
import { epochOverlap } from "@/lib/timeOverlap";

export type Window = { start: number; end: number };

/** Saved hours as real moments. Hours that touch, such as either side of midnight, are joined. */
export function hoursToWindows(ranges: { dateKey: string; startTime: string; endTime: string }[], timeZone: string): Window[] {
  const windows = ranges
    .map((r) => ({ start: sessionStartMs(r.dateKey, r.startTime, timeZone), end: sessionStartMs(r.dateKey, r.endTime, timeZone) }))
    .filter((w) => w.start < w.end)
    .sort((a, b) => a.start - b.start);
  const joined: Window[] = [];
  for (const w of windows) {
    const last = joined[joined.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else joined.push({ ...w });
  }
  return joined;
}

export function isCovered(windows: Window[], slot: Window): boolean {
  return windows.some((w) => w.start <= slot.start && slot.end <= w.end);
}

export function overlapsAny(busy: Window[], slot: Window): boolean {
  return busy.some((b) => epochOverlap(b.start, b.end, slot.start, slot.end));
}

export function windowFrom(start: number, minutes: number): Window {
  return { start, end: start + minutes * 60000 };
}

/** The time a session keeps an interviewer busy, including the break after it. */
export function busyWindow(b: {
  dateKey: string;
  time: string;
  project: { timezone: string; durationMinutes: number; bufferMinutes: number };
}): Window {
  return windowFrom(sessionStartMs(b.dateKey, b.time, b.project.timezone), b.project.durationMinutes + b.project.bufferMinutes);
}

/** Stored dates that could hold the same moments in any timezone: up to two days either side. */
export function datesAround(fromDate: string, toDate = fromDate): { gte: string; lte: string } {
  const shift = (dateKey: string, days: number) => {
    const d = new Date(`${dateKey}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  return { gte: shift(fromDate, -2), lte: shift(toDate, 2) };
}
