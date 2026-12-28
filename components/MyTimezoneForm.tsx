"use client";

import { useState } from "react";
import { Check, Globe } from "lucide-react";
import TimezonePicker from "@/components/TimezonePicker";
import { updateMyTimezoneAction } from "@/lib/actions";
import { cityName, formatClock, formatDay, localAt, ownZone, sessionStartMs } from "@/lib/timezone";

type Hours = { dateKey: string; startTime: string; endTime: string };

const place = (zone: string) => (zone === "UTC" ? "UTC" : cityName(zone));
const clock = (ms: number, zone: string) => formatClock(localAt(ms, zone).time);

export default function MyTimezoneForm({
  initial,
  nextHours,
  projectZones,
}: {
  initial: string | null;
  /** Their next saved hours, if any: used to show what a change means. */
  nextHours: Hours | null;
  projectZones: string[];
}) {
  const [saved, setSaved] = useState(initial);
  const [zone, setZone] = useState(initial ?? "");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Hours are read in their own timezone, or in each project's until they choose one.
  const readIn = saved ? [saved] : projectZones;
  const changesHours = !!nextHours && readIn.some((z) => ownZone(z, "UTC") !== zone);
  const elsewhere = projectZones.find((z) => ownZone(z, "UTC") !== zone);

  function example() {
    if (!nextHours || !elsewhere) return null;
    const start = sessionStartMs(nextHours.dateKey, nextHours.startTime, zone);
    const end = sessionStartMs(nextHours.dateKey, nextHours.endTime, zone);
    return `For example, ${formatDay(nextHours.dateKey, "short")}, ${formatClock(nextHours.startTime)}–${formatClock(nextHours.endTime)} will be ${clock(start, elsewhere)}–${clock(end, elsewhere)} in ${place(ownZone(elsewhere, "UTC"))}.`;
  }

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      const result = await updateMyTimezoneAction(zone);
      if (result.ok) {
        setSaved(zone);
        setMsg({ type: "ok", text: "Timezone saved." });
      } else {
        setMsg({ type: "err", text: result.reason ?? "Couldn't save. Please try again." });
      }
    } catch {
      setMsg({ type: "err", text: "Couldn't save. Please try again." });
    } finally {
      setSaving(false);
      setConfirming(false);
    }
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white shadow-sm p-4 mb-4 dark:border-gray-700 dark:bg-gray-900">
      <div className="flex items-start gap-3 mb-4">
        <Globe aria-hidden="true" className="w-5 h-5 text-gray-400 mt-0.5 dark:text-gray-500" />
        <div>
          <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-50">Your timezone</h2>
          <p className="text-xs text-gray-500 mt-1 dark:text-gray-400">Used for your availability, your sessions and your emails.</p>
        </div>
      </div>

      <div className="max-w-sm">
        <TimezonePicker
          value={zone}
          note=""
          onChange={(z) => { setZone(z); setConfirming(false); setMsg(null); }}
        />
        {!zone && <p className="text-xs text-gray-500 dark:text-gray-400">Not set. Your hours use each project&apos;s timezone.</p>}
      </div>

      {confirming ? (
        <div role="group" aria-labelledby="tz-warning" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
          <p id="tz-warning" role="alert">
            Your saved hours will be read as {place(zone)} time. {example()} Booked sessions won&apos;t move.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              autoFocus
              onClick={save}
              disabled={saving}
              className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {saving ? "Saving…" : "Change timezone"}
            </button>
            <button
              type="button"
              onClick={() => { setZone(saved ?? ""); setConfirming(false); }}
              disabled={saving}
              className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3 mt-4">
          <button
            type="button"
            onClick={() => (changesHours ? setConfirming(true) : save())}
            disabled={saving || !zone || zone === saved}
            className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {msg?.type === "ok" ? <Check className="w-4 h-4" /> : null}
            {saving ? "Saving…" : "Save"}
          </button>
          {msg && (
            <span role="status" className={`text-sm ${msg.type === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
              {msg.text}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
