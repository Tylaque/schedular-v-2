"use client";

import { useState } from "react";
import { CONSENT_MESSAGES, sameEmail, type ConsentAnswers, type ConsentForm, type ConsentRefusal, type PrivacyNotice } from "@/lib/consent";

const LINK = "-my-2 py-2 font-medium text-brand-600 underline hover:text-brand-700 dark:text-brand-300";

/** Remembers what was ticked, against the exact wording shown, so new wording is never ticked already. */
export function useConsent(form: ConsentForm, email: string) {
  const [agreedTo, setAgreedTo] = useState<string | null>(null);
  const [recordingFor, setRecordingFor] = useState<string | null>(null);
  const [error, setError] = useState<ConsentRefusal | null>(null);
  const forSomeoneElse = form.teamEmail !== null && !sameEmail(form.teamEmail, email);
  const agreed = form.terms !== null && agreedTo === form.terms.id;
  const allowed = form.recording !== null && recordingFor === form.recording.id;

  const refuse = (reason: ConsentRefusal) => {
    setError(reason);
    if (reason === "wording_changed") {
      setAgreedTo(null);
      setRecordingFor(null);
    }
    (document.getElementById("consent-terms") ?? document.getElementById("consent-recording"))?.focus();
  };

  return {
    form, forSomeoneElse, agreed, allowed, error, refuse,
    setAgreed: (yes: boolean) => { setAgreedTo(yes ? form.terms!.id : null); setError(null); },
    setAllowed: (yes: boolean) => { setRecordingFor(yes ? form.recording!.id : null); setError(null); },
    /** Shows what's missing beside the box. */
    incomplete: () => {
      if (forSomeoneElse || !form.terms || agreed) return false;
      refuse("terms_required");
      return true;
    },
    answers: (): ConsentAnswers | undefined => forSomeoneElse ? undefined : {
      termsId: agreed ? form.terms!.id : undefined,
      recording: form.recording ? { textId: form.recording.id, allow: allowed } : undefined,
    },
    reset: () => { setAgreedTo(null); setRecordingFor(null); setError(null); },
  };
}

/** Formatted wording that opens on the same screen. It is cleaned when it is saved. */
export function Wording({ id, label, html, children }: { id: string; label: string; html: string; children?: React.ReactNode }) {
  return (
    <div
      id={id}
      role="region"
      aria-label={label}
      tabIndex={0}
      className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200"
    >
      <div className="consent-text" dangerouslySetInnerHTML={{ __html: html }} />
      {children}
    </div>
  );
}

export function TermsBox({ terms, checked, onChange, error }: {
  terms: NonNullable<ConsentForm["terms"]>; checked: boolean; onChange: (yes: boolean) => void; error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="flex items-start gap-2.5 text-sm text-gray-700 dark:text-gray-200">
        <input
          id="consent-terms"
          type="checkbox"
          required
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-invalid={!!error}
          aria-describedby={error ? "consent-error" : undefined}
          className={`mt-0.5 h-5 w-5 shrink-0 rounded text-brand-500 ${error ? "border-red-500 outline outline-2 outline-red-500" : "border-gray-300 dark:border-gray-600"}`}
        />
        <div className="min-w-0 break-words">
          <label htmlFor="consent-terms">I agree to the <strong className="font-semibold">{terms.title}</strong></label>{" "}
          <button type="button" aria-expanded={open} aria-controls="consent-terms-text" aria-label={`${open ? "Close" : "Read"} the ${terms.title}`} onClick={() => setOpen(!open)} className={LINK}>
            {open ? "Close" : "Read more"}
          </button>
        </div>
      </div>
      {open && <Wording id="consent-terms-text" label={terms.title} html={terms.bodyHtml} />}
    </div>
  );
}

/** The boxes to tick. Someone from the team booking for another person sees a note instead. */
export function ConsentFields({ consent, waitlist = false }: { consent: ReturnType<typeof useConsent>; waitlist?: boolean }) {
  const { form, forSomeoneElse, error } = consent;
  const recording = waitlist ? null : form.recording;
  if (!form.terms && !recording) return null;
  if (forSomeoneElse) {
    const asks = [form.terms && `agree to the ${form.terms.title}`, recording && "say if the session can be recorded"].filter(Boolean).join(" and ");
    return (
      <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-200">
        You&apos;re signed in, so this is for someone else. {waitlist ? "If they take a place, we'll" : "We'll"} ask them to {asks}.
        {" "}For yourself, use {form.teamEmail}.
      </p>
    );
  }
  const message = error && CONSENT_MESSAGES[error](form.terms?.title ?? "terms");
  return (
    <div className="flex flex-col gap-3">
      {message && <p id="consent-error" role="alert" className="-mb-1 text-xs text-red-700 dark:text-red-300">{message}</p>}
      {form.terms && <TermsBox terms={form.terms} checked={consent.agreed} onChange={consent.setAgreed} error={message} />}
      {recording && (
        <div className="flex items-start gap-2.5 text-sm text-gray-700 dark:text-gray-200">
          <input
            id="consent-recording"
            type="checkbox"
            checked={consent.allowed}
            onChange={(e) => consent.setAllowed(e.target.checked)}
            aria-describedby="consent-recording-note"
            className="mt-0.5 h-5 w-5 shrink-0 rounded border-gray-300 text-brand-500 dark:border-gray-600"
          />
          <div className="min-w-0 break-words">
            <label htmlFor="consent-recording">This session can be recorded <span className="text-gray-500 dark:text-gray-400">(optional)</span></label>
            <p id="consent-recording-note" className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{recording.purpose} You can change your mind later.</p>
          </div>
        </div>
      )}
    </div>
  );
}

/** One line above the button, with the full notice a press away. Not something to tick. */
export function PrivacyLine({ notice }: { notice: PrivacyNotice | null }) {
  const [open, setOpen] = useState(false);
  if (!notice) return null;
  return (
    <div className="text-xs text-gray-500 dark:text-gray-400">
      <p>
        {notice.summary}{" "}
        <button type="button" aria-expanded={open} aria-controls="privacy-text" onClick={() => setOpen(!open)} className={LINK}>
          {open ? "Close privacy notice" : "Privacy notice"}
        </button>
      </p>
      {open && <Wording id="privacy-text" label="Privacy notice" html={notice.bodyHtml}><PrivacyContact email={notice.contactEmail} /></Wording>}
    </div>
  );
}

export function PrivacyContact({ email }: { email: string | null }) {
  if (!email) return null;
  return <p className="mt-3">Questions about your privacy? Email <a href={`mailto:${email}`} className="break-all underline">{email}</a>.</p>;
}
