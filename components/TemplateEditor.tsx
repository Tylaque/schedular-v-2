"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Editor } from "@tiptap/react";
import type { EmailAudience, EmailCategory } from "@prisma/client";
import { ArrowLeft, Code2, Loader2, Send } from "lucide-react";
import { saveTemplateAction, sendTestAction } from "@/lib/actions";
import { openTemplate, sameTemplate } from "@/lib/email-document";
import { AUDIENCE_LABELS, EMAIL_TYPES, fieldLabel, fieldsFor, findProblems, getEmailType, sampleContext } from "@/lib/email-fields";
import { sessionCard, starterTemplate } from "@/lib/email-starters";
import { renderTemplate } from "@/lib/template-utils";
import BodyBox from "@/components/email-editor/BodyBox";
import SubjectBox from "@/components/email-editor/SubjectBox";
import Toolbar from "@/components/email-editor/Toolbar";
import { useUnsavedWarning } from "@/components/email-editor/useUnsavedWarning";

export interface LiveTemplate {
  id: string;
  category: string;
  audience: string;
  version: number;
}

export interface EditedTemplate extends LiveTemplate {
  projectId: string | null;
  subject: string;
  bodyHtml: string;
}

const selectClass =
  "w-full mt-1 text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-700 disabled:bg-gray-100 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:disabled:bg-gray-900";

export default function TemplateEditor({ template, start, live, canSave, children }: {
  /** The template being edited. Leave out to create a new one. */
  template?: EditedTemplate;
  /** Which email a new template starts as. */
  start?: { category: string; audience: string };
  /** Live templates in the same scope that a save could replace. */
  live: LiveTemplate[];
  canSave: boolean;
  /** Extra side panels, such as history. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const isNew = !template;

  const [category, setCategory] = useState(template?.category ?? start!.category);
  const [audience, setAudience] = useState(template?.audience ?? start!.audience);
  const [original, setOriginal] = useState(() => template
    ? { subject: template.subject, bodyHtml: template.bodyHtml }
    : starterTemplate(category, audience));
  const [subject, setSubject] = useState(original.subject);
  const [bodyHtml, setBodyHtml] = useState(original.bodyHtml);

  // What the writing box was last loaded with. A new `id` reloads it.
  const [loaded, setLoaded] = useState(() => ({ id: 0, opened: openTemplate(original.bodyHtml), subject: original.subject }));
  const [advanced, setAdvanced] = useState(!loaded.opened.ok);
  const [preview, setPreview] = useState(false);

  const [bodyEditor, setBodyEditor] = useState<Editor | null>(null);
  const [subjectEditor, setSubjectEditor] = useState<Editor | null>(null);
  const [target, setTarget] = useState<"subject" | "message">("message");

  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  const type = getEmailType(category);
  const fields = useMemo(() => fieldsFor(category, audience), [category, audience]);
  const labelFor = (key: string) => fieldLabel(key, category);
  const card = useMemo(() => sessionCard(category, audience), [category, audience]);

  const bodyChanged = useMemo(() => !sameTemplate(bodyHtml, original.bodyHtml), [bodyHtml, original]);
  const dirty = bodyChanged || subject !== original.subject;
  const releaseWarning = useUnsavedWarning(dirty);
  // Untouched text is always sent back exactly as it was stored.
  const finalBody = bodyChanged ? bodyHtml : original.bodyHtml;

  const replaced = live.find((t) =>
    t.category === category && ((type?.audiences.length ?? 1) === 1 || t.audience === audience));
  const problems = useMemo(() => findProblems(category, subject, bodyHtml), [category, subject, bodyHtml]);
  const rendered = useMemo(
    () => (preview ? renderTemplate({ subject, bodyHtml: finalBody }, sampleContext(category, audience)) : null),
    [preview, subject, finalBody, category, audience]);

  const bodyIsEmpty = !bodyHtml.replace(/<[^>]*>|&nbsp;/g, "").trim();
  const blocked = !canSave
    ? template?.projectId
      ? "Only the project's owner or an organisation owner can save this template."
      : "Only organisation owners can save templates that apply to every project."
    : !subject.trim() && bodyIsEmpty ? "To save, add a subject and a message."
    : !subject.trim() ? "To save, add a subject."
    : bodyIsEmpty ? "To save, write a message."
    : null;

  function switchEmail(nextCategory: string, nextAudience: string) {
    if (dirty && !window.confirm("Start again with the ready-made text for this email? Your changes here will be lost.")) return;
    const starter = starterTemplate(nextCategory, nextAudience);
    setCategory(nextCategory);
    setAudience(nextAudience);
    setOriginal(starter);
    setSubject(starter.subject);
    setBodyHtml(starter.bodyHtml);
    setLoaded((l) => ({ id: l.id + 1, opened: openTemplate(starter.bodyHtml), subject: starter.subject }));
    setAdvanced(false);
    setPreview(false);
    setMessage(null);
  }

  function toggleAdvanced() {
    setPreview(false);
    if (!advanced) {
      setAdvanced(true);
      return;
    }
    const opened = openTemplate(finalBody);
    setLoaded((l) => ({ id: l.id + 1, opened, subject }));
    if (opened.ok) setAdvanced(false);
    else setMessage({ tone: "error", text: "This layout is too custom for the simple editor, so it stays in Advanced. Nothing has been changed." });
  }

  function insertField(key: string) {
    const editor = target === "subject" || advanced ? subjectEditor : bodyEditor;
    editor?.chain().focus().insertContent({ type: "field", attrs: { name: key } }).run();
  }

  function handleSave() {
    setMessage(null);
    if (!isNew && !dirty) {
      setMessage({ tone: "info", text: "Nothing has changed, so there was nothing to save." });
      return;
    }
    if (problems.length > 0 || replaced) setConfirming(true);
    else void save();
  }

  async function save() {
    setSaving(true);
    try {
      await saveTemplateAction({
        category: category as EmailCategory,
        audience: audience as EmailAudience,
        projectId: template?.projectId ?? null,
        subject,
        bodyHtml: finalBody,
      });
      releaseWarning();
      router.push(template?.projectId ? `/admin/templates?projectId=${template.projectId}` : "/admin/templates");
    } catch {
      setSaving(false);
      setConfirming(false);
      setMessage({ tone: "error", text: "The template couldn't be saved. Your text is still here. Please try again." });
    }
  }

  return (
    <div className="mx-auto max-w-6xl p-6">
      <Link href="/admin/templates" className="mb-4 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
        <ArrowLeft className="h-4 w-4" /> Back to templates
      </Link>
      <h1 className="text-xl font-bold text-gray-900 dark:text-gray-50">
        {isNew ? "New email template" : type?.label ?? template.category}
      </h1>
      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
        {!isNew && `Version ${template.version} · ${AUDIENCE_LABELS[template.audience as EmailAudience]} · ${template.projectId ? "This project only" : "All projects"}. `}
        {type?.sentTo}
      </p>

      {!canSave && (
        <div role="status" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
          You can look around and preview, but not save. {blocked}
        </div>
      )}

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          {isNew && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="text-xs font-medium text-gray-600 dark:text-gray-300">
                Which email is this?
                <select value={category} onChange={(e) => switchEmail(e.target.value, getEmailType(e.target.value)!.audiences[0])} className={selectClass}>
                  {EMAIL_TYPES.map((t) => <option key={t.category} value={t.category}>{t.label}</option>)}
                </select>
              </label>
              <label className="text-xs font-medium text-gray-600 dark:text-gray-300">
                Who receives it?
                <select value={audience} disabled={type!.audiences.length === 1} onChange={(e) => switchEmail(category, e.target.value)} className={selectClass}>
                  {type!.audiences.map((a) => <option key={a} value={a}>{AUDIENCE_LABELS[a]}</option>)}
                </select>
              </label>
            </div>
          )}

          <div className="rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900">
            <div className="sticky top-14 z-20 overflow-visible rounded-t-lg lg:top-0">
              <Toolbar
                editor={advanced ? null : bodyEditor}
                fields={fields}
                linkFields={type?.linkFields ?? []}
                labelFor={labelFor}
                card={card}
                target={target}
                onInsertField={insertField}
                preview={preview}
                onPreview={() => setPreview(!preview)}
              />
            </div>

            <div className="border-b border-gray-200 px-4 py-3 dark:border-gray-700">
              <div className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-300">Subject</div>
              {rendered && <div data-testid="preview-subject" className="px-3 py-2 text-sm font-medium text-gray-900 dark:text-gray-50">{rendered.subject}</div>}
              <div hidden={!!rendered}>
                <SubjectBox
                  key={`subject-${loaded.id}-${category}-${audience}`}
                  value={loaded.subject}
                  fields={fields}
                  labelFor={labelFor}
                  onChange={setSubject}
                  onFocus={() => setTarget("subject")}
                  onReady={setSubjectEditor}
                />
              </div>
            </div>

            {rendered && (
              <div className="bg-white">
                <p className="border-b border-gray-200 bg-brand-50 px-4 py-2 text-xs text-brand-700">
                  Preview with sample details. Real emails use each person&apos;s own.
                </p>
                <iframe title="Template preview" sandbox="" srcDoc={rendered.bodyHtml} className="h-[600px] w-full border-0" />
              </div>
            )}
            {!advanced && loaded.opened.ok && (
              <div hidden={!!rendered}>
                <BodyBox
                  key={`body-${loaded.id}-${category}-${audience}`}
                  doc={loaded.opened.doc}
                  wrapper={loaded.opened.wrapper}
                  fields={fields}
                  labelFor={labelFor}
                  onChange={setBodyHtml}
                  onFocus={() => setTarget("message")}
                  onReady={setBodyEditor}
                />
              </div>
            )}
            {advanced && !rendered && (
              <div className="p-4">
                {!loaded.opened.ok && (
                  <p className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
                    This template&apos;s layout is too custom for the simple editor, so it opens as HTML. Nothing has been changed.
                  </p>
                )}
                <label className="text-xs font-medium text-gray-600 dark:text-gray-300">
                  Message (HTML)
                  <textarea
                    value={bodyHtml}
                    onChange={(e) => setBodyHtml(e.target.value)}
                    rows={18}
                    spellCheck={false}
                    className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-950 dark:text-gray-100"
                  />
                </label>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleSave}
              disabled={!!blocked || saving}
              aria-describedby="save-help"
              className="rounded-lg bg-brand-500 px-6 py-2.5 text-sm font-semibold text-white hover:bg-brand-600 disabled:bg-gray-300 disabled:text-gray-600 dark:disabled:bg-gray-700 dark:disabled:text-gray-300"
            >
              {saving ? "Saving…" : "Save template"}
            </button>
            <p id="save-help" className="text-sm text-gray-600 dark:text-gray-300">{blocked ?? (dirty ? "You have unsaved changes." : "")}</p>
            <button type="button" onClick={toggleAdvanced} className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-gray-500 hover:bg-gray-200 dark:text-gray-400 dark:hover:bg-gray-800">
              <Code2 className="h-4 w-4" /> {advanced ? "Back to simple editor" : "Advanced (HTML)"}
            </button>
          </div>
          {message && (
            <p role={message.tone === "error" ? "alert" : "status"} className={`text-sm ${message.tone === "error" ? "text-red-700 dark:text-red-300" : "text-gray-700 dark:text-gray-200"}`}>
              {message.text}
            </p>
          )}
        </div>

        <div className="space-y-6">
          <TestPanel
            canSend={canSave && !blocked}
            onSend={(email) => sendTestAction(template?.id ?? null, email, {
              category: category as EmailCategory, audience: audience as EmailAudience, subject, bodyHtml: finalBody,
            })}
          />
          {children}
        </div>
      </div>

      {confirming && (
        <SaveDialog
          problems={problems}
          replaced={replaced}
          label={type?.label ?? category}
          audienceLabel={(type?.audiences.length ?? 1) > 1 ? AUDIENCE_LABELS[audience as EmailAudience] : null}
          projectOnly={!!template?.projectId}
          saving={saving}
          onSave={save}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

function TestPanel({ canSend, onSend }: { canSend: boolean; onSend: (email: string) => Promise<unknown> }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setState("busy");
    try {
      await onSend(email.trim());
      setState("done");
    } catch {
      setState("error");
    }
  }

  return (
    <form onSubmit={send} className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-gray-50">
        <Send className="h-4 w-4 text-gray-400" /> Test (log only)
      </h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
        No email is sent. This records what would go out, with sample details, in{" "}
        <Link href="/admin/templates/logs" target="_blank" className="text-brand-600 underline dark:text-indigo-300">Notification Logs</Link>. You don&apos;t need to save first.
      </p>
      <div className="mt-3 flex gap-2">
        <input
          type="email"
          required
          aria-label="Email address to record"
          value={email}
          onChange={(e) => { setEmail(e.target.value); setState("idle"); }}
          placeholder="name@example.com"
          className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
        />
        <button type="submit" disabled={!canSend || state === "busy"} className="flex items-center gap-1 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800">
          {state === "busy" && <Loader2 className="h-4 w-4 animate-spin" />} Log test
        </button>
      </div>
      <p role="status" className={`mt-2 text-sm ${state === "error" ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300"}`}>
        {state === "done" && "Test logged. No email was sent."}
        {state === "error" && "The test couldn't be logged. Please try again."}
      </p>
    </form>
  );
}

function SaveDialog({ problems, replaced, label, audienceLabel, projectOnly, saving, onSave, onCancel }: {
  problems: string[];
  replaced?: LiveTemplate;
  label: string;
  audienceLabel: string | null;
  projectOnly: boolean;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const name = `${label}${audienceLabel ? ` (${audienceLabel})` : ""}`;

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape" && !saving) onCancel();
    if (e.key !== "Tab") return;
    const buttons = Array.from(boxRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
    const edge = e.shiftKey ? buttons[0] : buttons[buttons.length - 1];
    if (document.activeElement === edge) {
      e.preventDefault();
      (e.shiftKey ? buttons[buttons.length - 1] : buttons[0])?.focus();
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onKeyDown={onKeyDown}>
      <div ref={boxRef} role="dialog" aria-modal="true" aria-labelledby="save-title" className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl dark:bg-gray-900">
        <h2 id="save-title" className="text-lg font-bold text-gray-900 dark:text-gray-50">
          {problems.length > 0 ? "Check this before saving" : "Replace the live template?"}
        </h2>
        {problems.length > 0 && (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-800 dark:text-gray-100">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        {replaced && (
          <p className="mt-3 text-sm text-gray-800 dark:text-gray-100">
            {name} already has a live template{projectOnly ? " for this project" : ""} (version {replaced.version}). Saving replaces it straight away, and the next email sent will use your new text.
          </p>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" autoFocus disabled={saving} onClick={onCancel} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800">
            Keep editing
          </button>
          <button type="button" disabled={saving} onClick={onSave} className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60">
            {saving ? "Saving…" : replaced ? "Replace live template" : "Save anyway"}
          </button>
        </div>
      </div>
    </div>
  );
}
