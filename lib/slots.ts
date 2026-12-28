import { formatClock, localAt, offsetLabel, sessionStartMs } from "@/lib/timezone";

/** A bookable time. dateKey and time are the project's; day and label are the viewer's. */
export type Slot = { dateKey: string; time: string; startMs: number; day: string; label: string };

export function toSlot(dateKey: string, time: string, projectZone: string, viewerZone: string): Slot {
  const startMs = sessionStartMs(dateKey, time, projectZone);
  const local = localAt(startMs, viewerZone);
  return { dateKey, time, startMs, day: local.dateKey, label: formatClock(local.time) };
}

/** Groups a project's open times by the viewer's own days, in order. */
export function slotsByDay(availability: Record<string, string[]>, projectZone: string, viewerZone: string): Record<string, Slot[]> {
  const days: Record<string, Slot[]> = {};
  const all = Object.entries(availability)
    .flatMap(([dateKey, times]) => times.map((time) => toSlot(dateKey, time, projectZone, viewerZone)))
    .sort((a, b) => a.startMs - b.startMs);
  for (const slot of all) (days[slot.day] ??= []).push(slot);
  for (const slots of Object.values(days)) {
    // When the clocks go back, the same clock time can happen twice in one day.
    const counts = new Map<string, number>();
    for (const s of slots) counts.set(s.label, (counts.get(s.label) ?? 0) + 1);
    for (const s of slots) if (counts.get(s.label)! > 1) s.label += ` (${offsetLabel(viewerZone, new Date(s.startMs))})`;
  }
  return days;
}
