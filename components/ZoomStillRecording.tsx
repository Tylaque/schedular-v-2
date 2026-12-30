"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { VideoOff } from "lucide-react";
import { stopZoomRecordingsAction } from "@/lib/actions";

type Row = { id: string; when: string; participant: string; coach: string; project: string; why: string };

/** Upcoming Zoom sessions that would record by themselves without permission, and a way to stop them. */
export default function ZoomStillRecording({ sessions, configured }: { sessions: Row[]; configured: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function stop() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await stopZoomRecordingsAction();
      setMessage(
        !result.ok ? { ok: false, text: "You don't have permission to do this." }
        : result.failed > 0 ? { ok: false, text: `${result.stopped} switched off. ${result.failed} couldn't be changed, so they're still listed. Please try again, or switch them off in Zoom.` }
        : { ok: true, text: `Done. Automatic recording is off for ${result.stopped === 1 ? "that session" : `all ${result.stopped} sessions`}.` });
      router.refresh();
    } catch {
      setMessage({ ok: false, text: "That didn't work. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="still-recording" className="mb-8 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
      <h2 id="still-recording" className="text-sm font-semibold text-gray-900 dark:text-gray-50">Upcoming sessions set to record without permission</h2>
      {sessions.length === 0 ? (
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">None. Zoom only records by itself when everyone in the session has said yes.</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Zoom will start recording {sessions.length === 1 ? "this session" : `these ${sessions.length} sessions`} by itself. Switching it off doesn&apos;t change the booking or the link, and doesn&apos;t delete any recording.
          </p>
          <ul className="mt-3 max-h-80 divide-y divide-gray-100 overflow-y-auto dark:divide-gray-800">
            {sessions.map((s) => (
              <li key={s.id} className="py-2 text-sm">
                <span className="font-medium text-gray-900 dark:text-gray-50">{s.participant}</span>{" "}
                <span className="text-gray-500 dark:text-gray-400">with {s.coach} · {s.project}</span>
                <span className="block text-xs text-gray-500 dark:text-gray-400">{s.when} · {s.why}</span>
              </li>
            ))}
          </ul>
          <button type="button" onClick={stop} disabled={busy || !configured} className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50">
            <VideoOff aria-hidden="true" className="h-4 w-4" /> {busy ? "Switching off…" : "Switch off automatic recording"}
          </button>
        </>
      )}
      {message && <p role={message.ok ? "status" : "alert"} className={`mt-3 text-sm ${message.ok ? "text-green-700 dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{message.text}</p>}
    </section>
  );
}
