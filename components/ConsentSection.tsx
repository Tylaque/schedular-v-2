"use client";

import Link from "next/link";
import TextEditor from "@/components/TextEditor";
import { RECORDING_PURPOSE, type ConsentSettingsInput } from "@/lib/consent";
import type { ConsentSettings } from "@/lib/data/consent";

const INPUT = "w-full text-sm border border-gray-300 rounded-lg px-3 py-2 dark:border-gray-600 dark:bg-gray-800";
const LABEL = "block text-xs font-semibold text-gray-700 mb-1 dark:text-gray-200";
const NOTE = "text-xs text-gray-500 dark:text-gray-400";

export type ConsentErrors = { title?: string; text?: string; purpose?: string };

export function initialConsent(settings?: ConsentSettings): Required<ConsentSettingsInput> {
  return {
    termsRequired: settings?.termsRequired ?? false,
    terms: { title: settings?.terms?.title ?? "", bodyHtml: settings?.terms?.bodyHtml ?? "" },
    recordingPermission: settings?.recordingPermission ?? false,
    recordingPurpose: settings?.recordingPurpose || RECORDING_PURPOSE,
  };
}

export function consentErrors(value: Required<ConsentSettingsInput>): ConsentErrors {
  const errors: ConsentErrors = {};
  if (value.termsRequired && !value.terms.title.trim()) errors.title = "Give the terms a name, such as Participant Terms.";
  if (value.termsRequired && !value.terms.bodyHtml.replace(/<[^>]*>|&nbsp;|\s/g, "")) errors.text = "Write the terms people will agree to.";
  if (value.recordingPermission && !value.recordingPurpose.trim()) errors.purpose = "Say what recordings are used for.";
  return errors;
}

/** Off by default: what people agree to when they book on this project. */
export default function ConsentSection({ value, onChange, saved, errors, privacyPublished, isOwner }: {
  value: Required<ConsentSettingsInput>;
  onChange: (value: Required<ConsentSettingsInput>) => void;
  saved?: ConsentSettings;
  errors: ConsentErrors;
  privacyPublished: boolean;
  isOwner: boolean;
}) {
  const set = (part: Partial<ConsentSettingsInput>) => onChange({ ...value, ...part });
  const problem = (id: string, text?: string) => text && <p id={id} role="alert" className="mt-1 text-xs text-red-600 dark:text-red-300">{text}</p>;
  return (
    <div id="consent" className="bg-white border border-gray-200 rounded-lg p-6 shadow-sm dark:bg-gray-900 dark:border-gray-700">
      <h2 className="text-sm font-bold text-gray-900 mb-1 dark:text-gray-50">Consent</h2>
      <p className={`${NOTE} mb-4`}>What people are asked when they book. Both are off unless you turn them on.</p>

      <label className="flex items-start gap-2.5 text-sm text-gray-700 cursor-pointer dark:text-gray-200">
        <input type="checkbox" checked={value.termsRequired} onChange={(e) => set({ termsRequired: e.target.checked })} className="mt-0.5 rounded border-gray-300 text-brand-500 dark:border-gray-600" />
        <span><span className="font-medium">People must agree to terms to book</span><span className={`block ${NOTE}`}>Adds a box to tick, with the full terms one press away.</span></span>
      </label>
      {value.termsRequired && (
        <div className="mt-3 space-y-4 sm:ml-7">
          <div>
            <label htmlFor="terms-name" className={LABEL}>Name of the terms</label>
            <input id="terms-name" value={value.terms.title} maxLength={80} placeholder="Participant Terms" aria-invalid={!!errors.title} aria-describedby={errors.title ? "terms-name-error" : undefined}
              onChange={(e) => set({ terms: { ...value.terms, title: e.target.value } })} className={INPUT} />
            <p className={`mt-1 ${NOTE}`}>People will see: &ldquo;I agree to the {value.terms.title.trim() || "Participant Terms"}&rdquo;</p>
            {problem("terms-name-error", errors.title)}
          </div>
          <div>
            <span className={LABEL}>The terms</span>
            <TextEditor html={value.terms.bodyHtml} label="The terms" onChange={(bodyHtml) => set({ terms: { ...value.terms, bodyHtml } })} />
            {problem("terms-text-error", errors.text)}
            <p className={`mt-1 ${NOTE}`}>
              {saved?.terms && `Version ${saved.terms.version}, saved ${new Date(saved.terms.savedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. `}
              Saving a change makes a new version, and people agree to it the next time they book. Existing bookings carry on.
            </p>
          </div>
        </div>
      )}

      <label className="mt-5 flex items-start gap-2.5 text-sm text-gray-700 cursor-pointer dark:text-gray-200">
        <input type="checkbox" checked={value.recordingPermission} onChange={(e) => set({ recordingPermission: e.target.checked })} className="mt-0.5 rounded border-gray-300 text-brand-500 dark:border-gray-600" />
        <span><span className="font-medium">Ask for permission to record</span><span className={`block ${NOTE}`}>An optional box, never ticked for them. Zoom records by itself only if everyone in the session says yes. While this is off, it never does.</span></span>
      </label>
      {value.recordingPermission && (
        <div className="mt-3 sm:ml-7">
          <label htmlFor="recording-purpose" className={LABEL}>What recordings are used for</label>
          <textarea id="recording-purpose" rows={2} value={value.recordingPurpose} maxLength={300} placeholder={RECORDING_PURPOSE} aria-invalid={!!errors.purpose} aria-describedby={errors.purpose ? "recording-purpose-error" : "recording-purpose-note"}
            onChange={(e) => set({ recordingPurpose: e.target.value })} className={INPUT} />
          <p id="recording-purpose-note" className={`mt-1 ${NOTE}`}>Shows under the box. If you know who recordings may be shared with, say so here. People who have already answered agreed to the earlier wording.</p>
          {problem("recording-purpose-error", errors.purpose)}
        </div>
      )}

      {(value.termsRequired || value.recordingPermission) && !privacyPublished && (
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
          Your privacy notice isn&apos;t published yet, so people booking won&apos;t see one.{" "}
          {isOwner ? <Link href="/admin/privacy-notice" className="font-semibold underline">Open the privacy notice</Link> : "The organisation owner can publish it."}
        </p>
      )}
    </div>
  );
}
