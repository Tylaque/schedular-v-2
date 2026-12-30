"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import TextEditor from "@/components/TextEditor";
import { PrivacyLine } from "@/components/ConsentFields";
import { savePrivacyNoticeAction } from "@/lib/actions";
import { useUnsavedWarning } from "@/components/email-editor/useUnsavedWarning";
import type { PrivacyInput } from "@/lib/consent";

const INPUT = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800";
const BUTTON = "rounded-lg px-5 py-2.5 text-sm font-semibold disabled:opacity-50";

export default function PrivacyNoticeEditor({ draft, live }: {
  draft: PrivacyInput;
  live: { version: number; when: string; sameAsDraft: boolean } | null;
}) {
  const router = useRouter();
  const [text, setText] = useState(draft);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const messageRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (message) messageRef.current?.focus(); }, [message]);
  useUnsavedWarning(dirty);

  function change(part: Partial<PrivacyInput>) {
    setText((t) => ({ ...t, ...part }));
    setDirty(true);
    setConfirming(false);
    setMessage(null);
  }

  async function save(publish: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await savePrivacyNoticeAction(text, publish);
      if (result.ok) {
        setDirty(false);
        setMessage({ ok: true, text: publish ? "Published. It now shows on every booking page." : "Draft saved. Nobody else can see it until you publish." });
        router.refresh();
      } else {
        setMessage({ ok: false, text: result.reason === "unauthorized" ? "Only the organisation owner can change this." : result.reason });
      }
    } catch {
      setMessage({ ok: false, text: "That didn't save. Please try again." });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-6">
      <p className={`rounded-lg border p-3 text-sm ${live ? "border-green-300 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-200" : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200"}`}>
        {live
          ? `Version ${live.version} has been live since ${live.when}.${live.sameAsDraft && !dirty ? "" : " Your changes below aren't live yet."}`
          : "Not published. People booking don't see a privacy notice yet."}
      </p>

      <div>
        <label htmlFor="privacy-summary" className="text-sm font-semibold text-gray-900 dark:text-gray-50">Short line</label>
        <p id="privacy-summary-note" className="mb-2 text-xs text-gray-500 dark:text-gray-400">Shown just above the Book button.</p>
        <input id="privacy-summary" aria-describedby="privacy-summary-note" value={text.summary} maxLength={200} onChange={(e) => change({ summary: e.target.value })} className={INPUT} />
      </div>
      <div>
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-50">Full notice</h2>
        <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">Opens when someone presses &ldquo;Privacy notice&rdquo;. Please have it checked by a qualified adviser before you publish.</p>
        <TextEditor html={draft.bodyHtml} label="Full notice" onChange={(bodyHtml) => change({ bodyHtml })} />
      </div>
      <div>
        <label htmlFor="privacy-email" className="text-sm font-semibold text-gray-900 dark:text-gray-50">Privacy contact email</label>
        <p id="privacy-email-note" className="mb-2 text-xs text-gray-500 dark:text-gray-400">Shown under the notice. Make sure someone reads this inbox.</p>
        <input id="privacy-email" type="email" aria-describedby="privacy-email-note" value={text.contactEmail} onChange={(e) => change({ contactEmail: e.target.value })} className={INPUT} />
      </div>

      {preview && (
        <section aria-label="Preview" className="rounded-lg border border-dashed border-gray-300 p-4 dark:border-gray-600">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Preview: what people booking will see</h2>
          <div className="max-w-sm">
            <PrivacyLine notice={{ ...text, contactEmail: text.contactEmail || null }} />
            <div aria-hidden="true" className="mt-3 w-full rounded-lg bg-brand-500 py-2.5 text-center text-sm font-semibold text-white">Confirm booking</div>
          </div>
        </section>
      )}

      {message && (
        <p ref={messageRef} tabIndex={-1} role={message.ok ? "status" : "alert"} className={`rounded-lg border p-3 text-sm ${message.ok ? "border-green-300 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-200" : "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-200"}`}>
          {message.text}
        </p>
      )}

      {confirming ? (
        <div className="rounded-lg border border-gray-300 p-4 dark:border-gray-600">
          <p className="mb-3 text-sm text-gray-700 dark:text-gray-200">Publish this notice? It will show on every booking page straight away.</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" autoFocus disabled={busy} onClick={() => save(true)} className={`${BUTTON} bg-brand-500 text-white hover:bg-brand-600`}>{busy ? "Publishing…" : "Yes, publish"}</button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={`${BUTTON} border border-gray-300 text-gray-700 dark:border-gray-600 dark:text-gray-200`}>Not yet</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={busy} onClick={() => save(false)} className={`${BUTTON} bg-brand-500 text-white hover:bg-brand-600`}>{busy ? "Saving…" : "Save draft"}</button>
          <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)} className={`${BUTTON} border border-gray-300 text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800`}>{preview ? "Hide preview" : "Preview"}</button>
          <button type="button" disabled={busy} onClick={() => setConfirming(true)} className={`${BUTTON} border border-brand-500 text-brand-600 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-gray-800`}>Publish…</button>
        </div>
      )}
    </div>
  );
}
