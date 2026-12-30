"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { TermsBox } from "@/components/ConsentFields";
import { CONSENT_MESSAGES, type ConsentForm } from "@/lib/consent";
import { agreeToTermsAction, setRecordingPermissionAction } from "./actions";

const PRIMARY = "inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600 disabled:opacity-50";
const SECONDARY = "inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800";

const STATUS = {
  given: "You've said this session can be recorded.",
  declined: "You've said this session can't be recorded.",
  withdrawn: "You've withdrawn permission to record. We've told the person running your session.",
};

/** A participant's own answers about the terms and recording. */
export default function ManageConsent({ bookingId, token, terms, recording, choice, past, contact }: {
  bookingId: string;
  token: string;
  /** Only while they still have to agree. */
  terms: ConsentForm["terms"];
  recording: ConsentForm["recording"];
  choice: "given" | "declined" | "withdrawn" | null;
  past: boolean;
  /** Who to ask about recordings that already exist. */
  contact: string;
}) {
  const router = useRouter();
  const [agreedTo, setAgreedTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [termsError, setTermsError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string; expired?: boolean } | null>(null);
  const messageRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (message) messageRef.current?.focus(); }, [message]);

  const canAllow = recording !== null && !past;
  const showRecording = choice !== null || canAllow;
  if (!terms && !showRecording && !message) return null;

  async function run(action: () => Promise<{ ok: true } | { ok: false; reason: string }>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      setMessage(
        result.ok ? { ok: true, text: done }
        : result.reason === "expired" ? { ok: false, expired: true, text: "For your security, this page has timed out." }
        : result.reason === "rate_limited" ? { ok: false, text: "You've changed this a lot. Please try again in 15 minutes." }
        : result.reason === "wording_changed" ? { ok: false, text: CONSENT_MESSAGES.wording_changed("") }
        : { ok: false, text: "This booking has just changed. Please check it and try again." });
      router.refresh();
    } catch {
      setMessage({ ok: false, text: "Something went wrong, so nothing was changed. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  function agree() {
    if (!terms) return;
    if (agreedTo !== terms.id) {
      setTermsError(CONSENT_MESSAGES.terms_required(terms.title));
      document.getElementById("consent-terms")?.focus();
      return;
    }
    run(() => agreeToTermsAction(bookingId, terms.id, token), "Thank you. You've agreed to the terms.");
  }
  const setRecording = (allow: boolean) => run(
    () => setRecordingPermissionAction(bookingId, allow, recording?.id, token),
    allow ? "Thank you. This session can be recorded." : choice === "given" ? "You've withdrawn permission to record." : "Thank you. This session won't be recorded.",
  );
  const spinner = busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />;

  return (
    <div className="space-y-4">
      {message && (
        <p ref={messageRef} tabIndex={-1} role={message.ok ? "status" : "alert"} className={`rounded-lg border p-3 text-sm ${message.ok ? "border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-900/40 dark:text-green-200" : "border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/40 dark:text-red-300"}`}>
          {message.text}{message.expired && <> <a href={`/manage/${bookingId}`} className="font-medium underline">Open your booking again</a>.</>}
        </p>
      )}
      {terms && (
        <section aria-labelledby="manage-terms" className="rounded-lg border-2 border-amber-400 p-4">
          <h2 id="manage-terms" className="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-50">Before your session</h2>
          {termsError && <p id="consent-error" role="alert" className="mb-2 text-xs text-red-700 dark:text-red-300">{termsError}</p>}
          <TermsBox terms={terms} checked={agreedTo === terms.id} onChange={(yes) => { setAgreedTo(yes ? terms.id : null); setTermsError(null); }} error={termsError} />
          <button type="button" onClick={agree} disabled={busy} className={`mt-3 ${PRIMARY}`}>{spinner} Agree</button>
        </section>
      )}
      {showRecording && (
        <section aria-labelledby="manage-recording" className="rounded-lg border border-gray-200 p-4 dark:border-gray-700">
          <h2 id="manage-recording" className="text-sm font-semibold text-gray-900 dark:text-gray-50">
            {choice === null ? "Can this session be recorded?" : "Recording"}
          </h2>
          {choice !== null && <p className="mt-1 text-sm text-gray-700 dark:text-gray-200">{STATUS[choice]}</p>}
          {canAllow && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{recording!.purpose} You can change your mind later.</p>}
          {choice === "withdrawn" && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              A recording that was already made hasn&apos;t been deleted. To ask about it, please contact {contact}.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
            {canAllow && choice !== "given" && <button type="button" disabled={busy} onClick={() => setRecording(true)} className={SECONDARY}>{spinner} Yes, it can be recorded</button>}
            {canAllow && choice === null && <button type="button" disabled={busy} onClick={() => setRecording(false)} className={SECONDARY}>No, don&apos;t record</button>}
            {choice === "given" && <button type="button" disabled={busy} onClick={() => setRecording(false)} className={SECONDARY}>{spinner} Withdraw permission</button>}
          </div>
        </section>
      )}
    </div>
  );
}
