// Default project settings for a session type: what they are, and how they fill
// in the project form. Used in the browser and on the server.

import { formatClock } from "@/lib/timezone";

/** Null, or an empty list, means "not set". Consent can only be turned on. */
export type SessionTypeDefaults = {
  durationMinutes: number | null;
  dailyStart: string | null;
  dailyEnd: string | null;
  includeWeekends: boolean | null;
  bufferMinutes: number | null;
  minNoticeHours: number | null;
  sessionCapacity: number | null;
  assignmentMode: "AUTO" | "PARTICIPANT_CHOICE" | null;
  certificationIds: string[];
  meetingPlatform: "auto" | "zoom" | "teams" | null;
  reminderHours: number[];
  termsRequired: boolean;
  recordingPermission: boolean;
};

export type SessionTypeClass = "STANDARD" | "FEEDBACK";

/** The parts of the project form a session type can fill in. */
export type FillableSettings = {
  durationMinutes: number;
  dailyStart: string;
  dailyEnd: string;
  includeWeekends: boolean;
  bufferMinutes: number;
  minNoticeHours: number;
  sessionCapacity: number;
  assignmentMode: "AUTO" | "PARTICIPANT_CHOICE";
  certificationIds: string[];
  meetingPlatformPreference: "auto" | "zoom" | "teams";
  reminderSchedules: { hoursBefore: number; label: string }[];
  termsRequired: boolean;
  recordingPermission: boolean;
};

export const NO_DEFAULTS: SessionTypeDefaults = {
  durationMinutes: null, dailyStart: null, dailyEnd: null, includeWeekends: null, bufferMinutes: null, minNoticeHours: null,
  sessionCapacity: null, assignmentMode: null, certificationIds: [], meetingPlatform: null, reminderHours: [],
  termsRequired: false, recordingPermission: false,
};

export const PLATFORM_LABELS = { auto: "Automatic", zoom: "Zoom only", teams: "Teams only" } as const;
export const ASSIGNMENT_LABELS = { AUTO: "Automatic", PARTICIPANT_CHOICE: "Participant choice" } as const;
export const REMINDER_CHOICES = [168, 72, 48, 24, 3, 1];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const joinWords = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

/** "3 days", "1 hour" or "30 minutes". 24 hours is how the project form says a day. */
export function reminderTime(hours: number): string {
  if (hours < 1) return plural(Math.round(hours * 60), "minute");
  return hours > 24 && hours % 24 === 0 ? plural(hours / 24, "day") : plural(hours, "hour");
}

function reminderLabel(hours: number): string {
  const [n, unit] = reminderTime(hours).split(" ");
  return `${n} ${unit[0].toUpperCase()}${unit.slice(1).replace(/s$/, "")} Reminder`;
}

type CertificationName = (id: string) => string;

/** Each setting as a person sees it. Daily hours are one setting, so half of them is never filled in. */
const SETTINGS = [
  { key: "duration", label: "Session duration", fields: ["durationMinutes"], text: (s) => plural(s.durationMinutes, "minute") },
  { key: "hours", label: "Daily hours", fields: ["dailyStart", "dailyEnd"], text: (s) => `${formatClock(s.dailyStart)} to ${formatClock(s.dailyEnd)}` },
  { key: "weekends", label: "Weekends", fields: ["includeWeekends"], text: (s) => (s.includeWeekends ? "included" : "not included") },
  { key: "buffer", label: "Buffer", fields: ["bufferMinutes"], text: (s) => plural(s.bufferMinutes, "minute") },
  { key: "notice", label: "Minimum notice", fields: ["minNoticeHours"], text: (s) => plural(s.minNoticeHours, "hour") },
  { key: "capacity", label: "Session capacity", fields: ["sessionCapacity"], text: (s) => plural(s.sessionCapacity, "person", "people") },
  { key: "assignment", label: "How interviewers are chosen", fields: ["assignmentMode"], text: (s) => ASSIGNMENT_LABELS[s.assignmentMode] },
  { key: "certifications", label: "Required certifications", fields: ["certificationIds"],
    text: (s, name) => joinWords(s.certificationIds.map(name)) || "none" },
  { key: "platform", label: "Meeting platform", fields: ["meetingPlatformPreference"], text: (s) => PLATFORM_LABELS[s.meetingPlatformPreference] },
  { key: "reminders", label: "Reminders", fields: ["reminderSchedules"], text: (s) => `${joinWords(hoursOf(s).map(reminderTime))} before` },
  { key: "terms", label: "Agreeing to terms", fields: ["termsRequired"], text: (s) => (s.termsRequired ? "on" : "off") },
  { key: "recording", label: "Permission to record", fields: ["recordingPermission"], text: (s) => (s.recordingPermission ? "on" : "off") },
] as const satisfies readonly {
  key: string; label: string; fields: readonly (keyof FillableSettings)[]; text: (s: FillableSettings, name: CertificationName) => string;
}[];

type Setting = (typeof SETTINGS)[number];
export type SettingKey = Setting["key"];

/** With no reminders listed, the usual two are still sent. */
const hoursOf = (s: FillableSettings) => (s.reminderSchedules.length ? s.reminderSchedules.map((r) => r.hoursBefore).sort((a, b) => b - a) : [24, 1]);

/** What a type fills in: only what it has a default for. */
function settingsFrom(d: SessionTypeDefaults | null | undefined): Partial<FillableSettings> {
  if (!d) return {};
  return {
    ...(d.durationMinutes !== null && { durationMinutes: d.durationMinutes }),
    ...(d.dailyStart !== null && d.dailyEnd !== null && { dailyStart: d.dailyStart, dailyEnd: d.dailyEnd }),
    ...(d.includeWeekends !== null && { includeWeekends: d.includeWeekends }),
    ...(d.bufferMinutes !== null && { bufferMinutes: d.bufferMinutes }),
    ...(d.minNoticeHours !== null && { minNoticeHours: d.minNoticeHours }),
    ...(d.sessionCapacity !== null && { sessionCapacity: d.sessionCapacity }),
    ...(d.assignmentMode !== null && { assignmentMode: d.assignmentMode }),
    ...(d.certificationIds.length > 0 && { certificationIds: d.certificationIds }),
    ...(d.meetingPlatform !== null && { meetingPlatformPreference: d.meetingPlatform }),
    ...(d.reminderHours.length > 0 && {
      reminderSchedules: [...d.reminderHours].sort((a, b) => b - a).map((h) => ({ hoursBefore: h, label: reminderLabel(h) })),
    }),
    ...(d.termsRequired && { termsRequired: true }),
    ...(d.recordingPermission && { recordingPermission: true }),
  };
}

const has = (setting: Setting, from: Partial<FillableSettings>) => setting.fields.every((f) => f in from);

function same(setting: Setting, a: FillableSettings, b: FillableSettings): boolean {
  if (setting.key === "reminders") return hoursOf(a).join() === hoursOf(b).join();
  if (setting.key === "certifications") return [...a.certificationIds].sort().join() === [...b.certificationIds].sort().join();
  return setting.fields.every((f) => a[f] === b[f]);
}

function copy(setting: Setting, to: FillableSettings, from: FillableSettings): FillableSettings {
  return { ...to, ...Object.fromEntries(setting.fields.map((f) => [f, from[f]])) };
}

export const hasDefaults = (d: SessionTypeDefaults | null | undefined) => Object.keys(settingsFrom(d)).length > 0;

/** Said as "Session duration: 45 minutes". */
export type SettingText = { key: SettingKey; label: string; value: string };

/** For an existing project: what choosing this type would change. Changes nothing itself. */
export function compareWithType(current: FillableSettings, defaults: SessionTypeDefaults | null | undefined, name: CertificationName) {
  const target = { ...current, ...settingsFrom(defaults) };
  const different = SETTINGS.filter((s) => !same(s, current, target));
  const next = different.reduce((form, s) => copy(s, form, target), current);
  return {
    next,
    changes: different
      .map((s) => ({ key: s.key as SettingKey, label: s.label, from: s.text(current, name), to: s.text(next, name) })),
  };
}

/**
 * For a new project: fills in the type's defaults, except where the person has
 * already changed a setting by hand. Anything an earlier type filled in goes
 * back to the usual starting value first.
 *
 * `filled` is the form as it was last filled in, so any difference from it was made by hand.
 */
export function fillNewProject(input: {
  current: FillableSettings; filled: FillableSettings; standard: FillableSettings; byHand: SettingKey[];
  defaults: SessionTypeDefaults | null | undefined; name: CertificationName;
}) {
  const from = settingsFrom(input.defaults);
  const target = { ...input.standard, ...from };
  let next = input.current;
  const byHand: SettingKey[] = [], filledIn: SettingText[] = [], kept: SettingText[] = [];
  for (const s of SETTINGS) {
    // Compared exactly, so a renamed reminder counts as a change too.
    const mine = input.byHand.includes(s.key) || s.fields.some((f) => JSON.stringify(input.current[f]) !== JSON.stringify(input.filled[f]));
    if (mine) byHand.push(s.key);
    else next = copy(s, next, target);
    if (!has(s, from)) continue;
    if (!mine) filledIn.push({ key: s.key, label: s.label, value: s.text(next, input.name) });
    else if (!same(s, next, target)) kept.push({ key: s.key, label: s.label, value: s.text(next, input.name) });
  }
  return { next, byHand, filledIn, kept };
}

/** One short line for the Session Types page. */
export function summariseDefaults(d: SessionTypeDefaults | null | undefined): string {
  if (!d || !hasDefaults(d)) return "None set";
  const parts = [
    d.durationMinutes !== null && `${d.durationMinutes} min`,
    d.dailyStart && d.dailyEnd && `${formatClock(d.dailyStart)} to ${formatClock(d.dailyEnd)}`,
    d.includeWeekends !== null && (d.includeWeekends ? "Weekends" : "No weekends"),
    d.meetingPlatform && (d.meetingPlatform === "auto" ? "Automatic meetings" : PLATFORM_LABELS[d.meetingPlatform]),
    d.reminderHours.length > 0 && plural(d.reminderHours.length, "reminder"),
    d.bufferMinutes !== null && `${d.bufferMinutes} min buffer`,
    d.minNoticeHours !== null && `${d.minNoticeHours} h notice`,
    d.sessionCapacity !== null && plural(d.sessionCapacity, "person", "people"),
    d.assignmentMode && (d.assignmentMode === "AUTO" ? "Automatic interviewer" : "Participant chooses"),
    d.certificationIds.length > 0 && plural(d.certificationIds.length, "certification"),
    d.termsRequired && "Terms",
    d.recordingPermission && "Recording permission",
  ].filter((p): p is string => !!p);
  return parts.length > 4 ? `${parts.slice(0, 3).join(" · ")} · ${parts.length - 3} more` : parts.join(" · ");
}

export type DefaultsErrors = Partial<Record<SettingKey, string>>;

/** Checks what was typed, with the same limits as the project form. Anything can be sent here. */
export function checkDefaults(input: unknown, classification: SessionTypeClass):
  { ok: true; value: SessionTypeDefaults } | { ok: false; errors: DefaultsErrors } {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const errors: DefaultsErrors = {};
  const blank = (v: unknown) => v === null || v === undefined || v === "";
  const whole = (key: SettingKey, v: unknown, min: number, max: number, unit: string): number | null => {
    if (blank(v)) return null;
    if (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max) return v;
    errors[key] = `Use a whole number from ${min} to ${max.toLocaleString("en-US")}${unit}, or leave it blank.`;
    return null;
  };
  const oneOf = <T extends string>(key: SettingKey, v: unknown, allowed: readonly T[]): T | null => {
    if (blank(v)) return null;
    if (allowed.includes(v as T)) return v as T;
    errors[key] = "Please choose one of the options.";
    return null;
  };
  const time = (v: unknown) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

  const value: SessionTypeDefaults = {
    durationMinutes: whole("duration", raw.durationMinutes, 5, 480, " minutes"),
    dailyStart: time(raw.dailyStart),
    dailyEnd: time(raw.dailyEnd),
    includeWeekends: typeof raw.includeWeekends === "boolean" ? raw.includeWeekends : null,
    bufferMinutes: whole("buffer", raw.bufferMinutes, 0, 1440, " minutes"),
    minNoticeHours: whole("notice", raw.minNoticeHours, 0, 8760, " hours"),
    sessionCapacity: whole("capacity", raw.sessionCapacity, 1, 1000, " people"),
    assignmentMode: oneOf("assignment", raw.assignmentMode, ["AUTO", "PARTICIPANT_CHOICE"]),
    certificationIds: Array.isArray(raw.certificationIds) ? [...new Set(raw.certificationIds.filter((id): id is string => typeof id === "string"))] : [],
    meetingPlatform: oneOf("platform", raw.meetingPlatform, ["auto", "zoom", "teams"]),
    reminderHours: [],
    termsRequired: raw.termsRequired === true,
    recordingPermission: raw.recordingPermission === true,
  };
  if (blank(raw.dailyStart) !== blank(raw.dailyEnd)) errors.hours = "Set both a start and an end time, or leave both blank.";
  else if (!blank(raw.dailyStart) && !(value.dailyStart && value.dailyEnd)) errors.hours = "Please use times such as 09:00.";
  else if (value.dailyStart && value.dailyEnd && value.dailyEnd <= value.dailyStart) errors.hours = "End time must be after start time.";
  if (classification === "FEEDBACK" && value.assignmentMode === "PARTICIPANT_CHOICE") {
    errors.assignment = "Feedback types hide the interviewer's name, so participants can't choose one.";
  }
  if (!blank(raw.reminderHours)) {
    const hours = Array.isArray(raw.reminderHours) ? [...new Set(raw.reminderHours)] : [NaN];
    if (hours.length > 10 || hours.some((h) => typeof h !== "number" || !(h >= 0.25 && h <= 720))) errors.reminders = "Use up to 10 reminders, from 15 minutes to 30 days before.";
    else value.reminderHours = (hours as number[]).sort((a, b) => b - a);
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value };
}
