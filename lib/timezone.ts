function offsetMs(instantMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - instantMs;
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
