import { AlertTriangle, Video, VideoOff } from "lucide-react";
import { TERMS_PENDING, ZOOM_STILL_ON, type SessionConsent } from "@/lib/consent";

const CHIP = "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold";

/** Whether the coach may record, and whether the terms are agreed. */
export default function SessionConsentChips({ consent, status }: { consent: SessionConsent; status: string }) {
  if (status === "cancelled" || status === "rescheduled") return null;
  // Afterwards, only what affects a recording that may already exist.
  if (status === "completed" && !consent.canRecord && !consent.withdrawn) return null;
  const over = status === "completed";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {consent.canRecord ? (
        <span className={`${CHIP} bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200`}>
          <Video aria-hidden="true" className="h-3.5 w-3.5" /> {over ? "Recording allowed" : "OK to record"}
        </span>
      ) : (
        <span className={`${CHIP} bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200`}>
          <VideoOff aria-hidden="true" className="h-3.5 w-3.5" /> {over ? "Recording permission withdrawn" : <>Do not record <span className="font-normal">· {consent.recording}</span></>}
        </span>
      )}
      {!over && consent.terms === "pending" && (
        <span className={`${CHIP} bg-amber-400 text-gray-900`}>
          <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" /> {TERMS_PENDING}
        </span>
      )}
      {!over && consent.terms === "agreed" && <span className="text-xs text-gray-500 dark:text-gray-400">Terms agreed</span>}
      {!over && consent.zoomStillOn && <p className="w-full text-xs font-medium text-red-700 dark:text-red-300">{ZOOM_STILL_ON}</p>}
    </div>
  );
}
