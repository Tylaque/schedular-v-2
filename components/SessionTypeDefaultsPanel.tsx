"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { saveSessionTypeDefaultsAction } from "@/lib/actions";
import {
  ASSIGNMENT_LABELS, checkDefaults, NO_DEFAULTS, PLATFORM_LABELS, REMINDER_CHOICES, reminderTime, summariseDefaults,
  type DefaultsErrors, type SessionTypeClass, type SessionTypeDefaults, type SettingKey,
} from "@/lib/session-type-defaults";

const INPUT = "mt-1 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800";
const LABEL = "block text-xs font-medium text-gray-600 dark:text-gray-300";
const NOTE = "text-xs text-gray-500 dark:text-gray-400";
const TICK = "flex min-h-[36px] items-center gap-2 text-sm text-gray-700 cursor-pointer dark:text-gray-200";
const BOX = "h-4 w-4 rounded border-gray-300 text-brand-500 dark:border-gray-600";

const NUMBERS = ["durationMinutes", "bufferMinutes", "minNoticeHours", "sessionCapacity"] as const;
type NumberField = (typeof NUMBERS)[number];
/** Numbers are kept as typed, so a mistake is never lost or changed. */
type Draft = Omit<SessionTypeDefaults, NumberField> & Record<NumberField, string>;

const toDraft = (d: SessionTypeDefaults | null): Draft => {
  const from = d ?? NO_DEFAULTS;
  return { ...from, ...(Object.fromEntries(NUMBERS.map((f) => [f, from[f] === null ? "" : String(from[f])])) as Record<NumberField, string>) };
};
const fromDraft = (d: Draft): SessionTypeDefaults => ({
  ...d, ...(Object.fromEntries(NUMBERS.map((f) => [f, d[f].trim() === "" ? null : Number(d[f])])) as Record<NumberField, number | null>),
});
const yesNo = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");

/** What choosing this type fills in on the project form. Closed until someone opens it. */
export default function SessionTypeDefaultsPanel({ type, certifications, onSaved }: {
  type: { id: string; name: string; classification: SessionTypeClass; defaults: SessionTypeDefaults | null };
  certifications: { id: string; name: string }[];
  onSaved: (defaults: SessionTypeDefaults | null) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => toDraft(type.defaults));
  const [errors, setErrors] = useState<DefaultsErrors>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const feedback = type.classification === "FEEDBACK";
  // Feedback types always assign automatically, so a choice made before the type became one doesn't count.
  const text = (d: Draft) => JSON.stringify({ ...d, ...(feedback && { assignmentMode: null }) });
  const changed = text(draft) !== text(toDraft(type.defaults));
  const isBlank = text(draft) === text(toDraft(null));

  function set(part: Partial<Draft>, key: SettingKey) {
    setDraft((prev) => ({ ...prev, ...part }));
    setErrors(({ [key]: _fixed, ...rest }) => rest);
    setMessage(null);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const values = { ...fromDraft(draft), ...(feedback && { assignmentMode: null }) };
    const checked = checkDefaults(values, type.classification);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return setMessage({ ok: false, text: "Not saved yet. Please check the settings marked in red." });
    setSaving(true);
    setMessage(null);
    try {
      const result = await saveSessionTypeDefaultsAction(type.id, values);
      if (result.ok) {
        setDraft(toDraft(result.defaults));
        onSaved(result.defaults);
        setMessage({ ok: true, text: result.defaults ? "Saved. New projects can use these. Existing projects haven't changed." : "Cleared. Choosing this type no longer fills anything in." });
      } else {
        setErrors(result.errors ?? {});
        setMessage({
          ok: false,
          text: result.reason === "unauthorized" ? "Only the organisation owner can change these. Nothing was saved."
            : result.reason === "not_found" ? "This session type has been deactivated, so nothing was saved."
            : "Not saved yet. Please check the settings marked in red.",
        });
      }
    } catch {
      setMessage({ ok: false, text: "That didn't save. What you typed is still here. Please check your connection and try again." });
    } finally {
      setSaving(false);
    }
  }

  const error = (key: SettingKey) => errors[key] && <p id={`${id}-${key}-error`} className="mt-1 text-xs text-red-600 dark:text-red-300">{errors[key]}</p>;
  const invalid = (key: SettingKey) => (errors[key] ? { "aria-invalid": true, "aria-describedby": `${id}-${key}-error` } : {});
  const number = (field: NumberField, key: SettingKey, label: string, min: number) => (
    <div>
      <label htmlFor={`${id}-${key}`} className={LABEL}>{label}</label>
      <input id={`${id}-${key}`} type="number" inputMode="numeric" min={min} step="any" placeholder="Not set" value={draft[field]}
        onChange={(e) => set({ [field]: e.target.value }, key)} className={INPUT} {...invalid(key)} />
      {error(key)}
    </div>
  );
  const group = (title: string, children: React.ReactNode) => (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-50">{title}</legend>
      {children}
    </fieldset>
  );

  return (
    <div className="border-t border-gray-100 dark:border-gray-800">
      <h3>
        <button type="button" aria-expanded={open} aria-controls={`${id}-panel`} onClick={() => setOpen(!open)}
          className="flex min-h-[44px] w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-800">
          <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
          <span className="flex min-w-0 flex-wrap gap-x-2">
            <span className="font-medium text-gray-700 dark:text-gray-200">Default settings<span className="sr-only"> for {type.name}</span></span>
            <span className={changed ? "text-amber-700 dark:text-amber-300" : "text-gray-500 dark:text-gray-400"}>{changed ? "Not saved yet" : summariseDefaults(type.defaults)}</span>
          </span>
        </button>
      </h3>
      {open && (
        <form id={`${id}-panel`} noValidate onSubmit={save} className="space-y-5 px-4 pb-4 pt-1">
          <p className={NOTE}>Filled in when someone chooses {type.name} for a project, and they can change any of it. Blank means not filled in.</p>

          {group("Times", (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {number("durationMinutes", "duration", "Session duration (min)", 5)}
              {number("bufferMinutes", "buffer", "Buffer (min)", 0)}
              {number("minNoticeHours", "notice", "Min. notice (hours)", 0)}
              <div>
                <label htmlFor={`${id}-weekends`} className={LABEL}>Weekends</label>
                <select id={`${id}-weekends`} value={yesNo(draft.includeWeekends)} onChange={(e) => set({ includeWeekends: e.target.value ? e.target.value === "yes" : null }, "weekends")} className={INPUT}>
                  <option value="">Not set</option><option value="yes">Include</option><option value="no">Don&apos;t include</option>
                </select>
              </div>
              <div className="col-span-2 min-w-0">
                <div className="grid grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label htmlFor={`${id}-start`} className={LABEL}>Daily start time</label>
                    <input id={`${id}-start`} type="time" value={draft.dailyStart ?? ""} onChange={(e) => set({ dailyStart: e.target.value || null }, "hours")} className={INPUT} {...invalid("hours")} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor={`${id}-end`} className={LABEL}>Daily end time</label>
                    <input id={`${id}-end`} type="time" value={draft.dailyEnd ?? ""} onChange={(e) => set({ dailyEnd: e.target.value || null }, "hours")} className={INPUT} {...invalid("hours")} />
                  </div>
                </div>
                {error("hours")}
              </div>
            </div>
          ))}

          {group("People", (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {number("sessionCapacity", "capacity", "Session capacity", 1)}
                {!feedback && (
                  <div className="sm:col-span-2">
                    <label htmlFor={`${id}-assignment`} className={LABEL}>Interviewer chosen by</label>
                    <select id={`${id}-assignment`} value={draft.assignmentMode ?? ""} onChange={(e) => set({ assignmentMode: (e.target.value || null) as Draft["assignmentMode"] }, "assignment")} className={INPUT} {...invalid("assignment")}>
                      <option value="">Not set</option>
                      {Object.entries(ASSIGNMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    {error("assignment")}
                  </div>
                )}
              </div>
              {feedback && <p className={`mt-2 ${NOTE}`}>Feedback types hide the interviewer&apos;s name, so one is always assigned automatically.</p>}
              {certifications.length > 0 && (
                <div role="group" aria-labelledby={`${id}-certifications`} className="mt-3">
                  <p id={`${id}-certifications`} className={LABEL}>Required certifications</p>
                  <div className="flex flex-wrap gap-x-5">
                    {certifications.map((c) => (
                      <label key={c.id} className={TICK}>
                        <input type="checkbox" className={BOX} checked={draft.certificationIds.includes(c.id)}
                          onChange={(e) => set({ certificationIds: e.target.checked ? [...draft.certificationIds, c.id] : draft.certificationIds.filter((x) => x !== c.id) }, "certifications")} />
                        {c.name}
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </>
          ))}

          {group("Meetings and reminders", (
            <>
              <div className="sm:max-w-[16rem]">
                <label htmlFor={`${id}-platform`} className={LABEL}>Meeting platform</label>
                <select id={`${id}-platform`} value={draft.meetingPlatform ?? ""} onChange={(e) => set({ meetingPlatform: (e.target.value || null) as Draft["meetingPlatform"] }, "platform")} className={INPUT}>
                  <option value="">Not set</option>
                  {Object.entries(PLATFORM_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <div role="group" aria-labelledby={`${id}-reminders`} className="mt-3">
                <p id={`${id}-reminders`} className={LABEL}>Send reminders before the session</p>
                <div className="flex flex-wrap gap-x-5">
                  {REMINDER_CHOICES.map((h) => (
                    <label key={h} className={TICK}>
                      <input type="checkbox" className={BOX} checked={draft.reminderHours.includes(h)}
                        onChange={(e) => set({ reminderHours: [...draft.reminderHours.filter((x) => x !== h), ...(e.target.checked ? [h] : [])].sort((a, b) => b - a) }, "reminders")} />
                      {reminderTime(h)}
                    </label>
                  ))}
                </div>
                {error("reminders")}
              </div>
            </>
          ))}

          {group("Consent", (
            <>
              <label className={TICK}>
                <input type="checkbox" className={BOX} checked={draft.termsRequired} onChange={(e) => set({ termsRequired: e.target.checked }, "terms")} />
                People must agree to terms to book
              </label>
              <label className={TICK}>
                <input type="checkbox" className={BOX} checked={draft.recordingPermission} onChange={(e) => set({ recordingPermission: e.target.checked }, "recording")} />
                Ask for permission to record
              </label>
              <p className={`mt-1 ${NOTE}`}>This only turns them on. The wording is written in each project.</p>
            </>
          ))}

          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={saving || !changed} className="min-h-[44px] rounded-lg bg-brand-500 px-4 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50">
              {saving ? "Saving…" : "Save defaults"}
            </button>
            {!isBlank && (
              <button type="button" disabled={saving} onClick={() => { setDraft(toDraft(null)); setErrors({}); setMessage(null); }}
                className="min-h-[44px] rounded-lg px-3 text-sm font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800">
                Clear all
              </button>
            )}
          </div>
          <p role={message && !message.ok ? "alert" : "status"} className={message ? `text-sm ${message.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-600 dark:text-red-300"}` : "sr-only"}>
            {message?.text}
          </p>
        </form>
      )}
    </div>
  );
}
