"use client";

import type { Slot } from "@/lib/slots";
import { formatDay } from "@/lib/timezone";

type TimeSlotListProps = {
  slots: Slot[];
  selected: Slot | null;
  onSelect: (slot: Slot) => void;
  /** The start of the session being moved, which can't be chosen again. */
  currentMs?: number;
};

export function TimeSlotList({ slots, selected, onSelect, currentMs }: TimeSlotListProps) {
  return (
    <div className="flex flex-col gap-1">
      {slots.map((slot) => {
        const isCurrent = slot.startMs === currentMs;
        const isSelected = slot.startMs === selected?.startMs;
        return (
          <button
            key={slot.startMs}
            onClick={() => { if (!isCurrent) onSelect(slot); }}
            disabled={isCurrent}
            aria-pressed={isSelected}
            className={`w-full text-left px-3 py-1.5 rounded text-sm transition-colors ${
              isSelected
                ? "bg-brand-500 text-white font-semibold"
                : isCurrent
                ? "text-gray-300 dark:text-gray-400 cursor-not-allowed"
                : "border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-100 hover:bg-brand-50"
            }`}
          >
            {slot.label}
            {isCurrent && " (current)"}
          </button>
        );
      })}
    </div>
  );
}

type SlotPickerProps = {
  days: Record<string, Slot[]>;
  selectedDay: string | null;
  selected: Slot | null;
  onSelectDay: (day: string) => void;
  onSelect: (slot: Slot) => void;
  current: Slot;
};

export default function SlotPicker({ days, selectedDay, selected, onSelectDay, onSelect, current }: SlotPickerProps) {
  const slots = selectedDay ? days[selectedDay] ?? [] : [];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-[1fr_200px] gap-4">
      <div className="space-y-1 max-h-64 overflow-y-auto">
        {Object.keys(days).sort().map((day) => (
          <button
            key={day}
            onClick={() => onSelectDay(day)}
            className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors ${
              selectedDay === day
                ? "bg-brand-50 border border-brand-300 text-brand-700 dark:bg-brand-700/40 dark:border-brand-700 dark:text-brand-100"
                : "hover:bg-gray-50 dark:hover:bg-gray-800 border border-transparent text-gray-700 dark:text-gray-200"
            }`}
          >
            <span className="font-medium">{formatDay(day)}</span>
            {day === current.day && <span className="ml-2 text-xs text-gray-400 dark:text-gray-500">(current)</span>}
            <span className="ml-2 text-xs text-gray-400 dark:text-gray-500">{days[day].length} {days[day].length === 1 ? "slot" : "slots"}</span>
          </button>
        ))}
      </div>

      <div>
        {selectedDay ? (
          <div className="space-y-1">
            <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{formatDay(selectedDay)}</p>
            {slots.length > 0 ? (
              <TimeSlotList slots={slots} selected={selected} onSelect={onSelect} currentMs={current.startMs} />
            ) : (
              <p className="text-xs text-gray-400 dark:text-gray-500">No slots available</p>
            )}
          </div>
        ) : (
          <p className="text-xs text-gray-400 dark:text-gray-500">Select a date</p>
        )}
      </div>
    </div>
  );
}
