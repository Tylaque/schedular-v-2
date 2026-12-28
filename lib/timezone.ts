// One place for turning a project's local date and time into a real moment.
// Safe in both server and browser code.

const formatters = new Map<string, Intl.DateTimeFormat>();

function offsetMs(instantMs: number, timeZone: string): number {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  const minuteMs = Math.floor(instantMs / 60000) * 60000;
  const parts = formatter.formatToParts(new Date(minuteMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - minuteMs;
}

export const TIMEZONE_ERROR = "Choose a timezone from the list.";

/** Named places such as "Africa/Nairobi", or "UTC". Not "EST" or "GMT+3". */
export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone === "UTC") return true;
  if (typeof timeZone !== "string" || !/^[A-Z][A-Za-z]+\/[A-Za-z]/.test(timeZone) || timeZone.startsWith("Etc/")) return false;
  try {
    offsetMs(0, timeZone);
    return true;
  } catch {
    return false;
  }
}

export function timezoneLockedMessage(upcoming: number): string {
  const one = upcoming === 1;
  return `This project has ${upcoming} upcoming ${one ? "session" : "sessions"}, so its timezone can't be changed. Changing it would move ${one ? "its" : "their"} real start ${one ? "time" : "times"}. Cancel ${one ? "it" : "them"} or wait until ${one ? "it has" : "they've"} finished.`;
}

/**
 * The real moment of a date ("YYYY-MM-DD") and time ("9:00" or "09:00") in an
 * IANA timezone, correct on days when the clocks change. A time that happens
 * twice means the first one; a time that is skipped moves forward by the gap.
 * Returns null when the date, time or timezone is not valid.
 */
export function zonedTimeToInstant(dateKey: string, time: string, timeZone: string): Date | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  const clock = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!date || !clock || !timeZone) return null;
  const wall = Date.UTC(+date[1], +date[2] - 1, +date[3], +clock[1], +clock[2]);
  const day = 24 * 60 * 60 * 1000;
  try {
    const before = offsetMs(wall - day, timeZone);
    const after = offsetMs(wall + day, timeZone);
    const matches = [before, after]
      .map((offset) => wall - offset)
      .filter((instant) => instant + offsetMs(instant, timeZone) === wall);
    return new Date(matches.length > 0 ? Math.min(...matches) : wall - before);
  } catch {
    return null; // not a timezone the platform knows
  }
}

/** As zonedTimeToInstant, but an unknown timezone counts as UTC. NaN if the date or time is malformed. */
export function sessionStartMs(dateKey: string, time: string, timeZone: string): number {
  const start = zonedTimeToInstant(dateKey, time, timeZone) ?? zonedTimeToInstant(dateKey, time, "UTC");
  return start ? start.getTime() : NaN;
}

/** False for a time the clocks jump over, such as 2:30 AM on a spring change day. */
export function localTimeExists(dateKey: string, time: string, timeZone: string): boolean {
  const start = zonedTimeToInstant(dateKey, time, timeZone);
  if (!start) return true; // unknown timezone: treated as UTC, which has no changes
  const [h, m] = time.split(":").map(Number);
  const local = new Date(start.getTime() + offsetMs(start.getTime(), timeZone));
  return local.getUTCHours() === h && local.getUTCMinutes() === m;
}

function localNow(timeZone: string, at: Date): Date {
  try {
    return new Date(at.getTime() + offsetMs(at.getTime(), timeZone));
  } catch {
    return at;
  }
}

/** Today's date ("YYYY-MM-DD") in a timezone. */
export function todayKeyIn(timeZone: string, now = new Date()): string {
  return localNow(timeZone, now).toISOString().slice(0, 10);
}

/** The time in a timezone, such as "2:15 PM". */
export function clockIn(timeZone: string, at = new Date()): string {
  const local = localNow(timeZone, at);
  const h = local.getUTCHours();
  return `${h % 12 || 12}:${String(local.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** Offset at a moment, such as "GMT+3" or "GMT+5:30". */
export function offsetLabel(timeZone: string, at = new Date()): string {
  const minutes = Math.round((localNow(timeZone, at).getTime() - at.getTime()) / 60000);
  if (minutes === 0) return "GMT";
  const abs = Math.abs(minutes);
  const rest = abs % 60 ? `:${String(abs % 60).padStart(2, "0")}` : "";
  return `GMT${minutes < 0 ? "-" : "+"}${Math.floor(abs / 60)}${rest}`;
}

/** "Africa/Nairobi" → "Nairobi" */
export function cityName(timeZone: string): string {
  return timeZone.split("/").pop()!.replace(/_/g, " ");
}

/** For people reading a time: "Nairobi time (GMT+3)". An unknown timezone counts as UTC. */
export function zoneLabel(timeZone: string, at = new Date()): string {
  if (timeZone === "UTC" || !isValidTimeZone(timeZone)) return "UTC";
  return `${cityName(timeZone)} time (${offsetLabel(timeZone, at)})`;
}
