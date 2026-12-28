// What each email really receives when it is sent. This is the single source for
// the template editor: which categories and audiences exist, which fields can be
// inserted, their plain names, and the sample data used in previews and tests.
// Keep it in step with the context objects built by the senders (listed below).

export type FieldGroup = "Person" | "Session" | "Links" | "Company";
export type Audience = "participant" | "admin" | "super_admin";

export interface EmailField {
  key: string;
  label: string;
  group: FieldGroup;
  sample: string;
}

export interface EmailType {
  category: string;
  label: string;
  /** Who can be chosen. Only booking confirmations differ by audience. */
  audiences: Audience[];
  /** Plain-English note on who gets it. */
  sentTo: string;
  fields: EmailField[];
  /** Fields that can be the destination of a button or link. */
  linkFields: string[];
}

export const AUDIENCE_LABELS: Record<Audience, string> = {
  participant: "Participant",
  admin: "Admin",
  super_admin: "Super admin / owner",
};

const FIELDS: Record<string, Omit<EmailField, "key">> = {
  participant_name: { label: "Participant's name", group: "Person", sample: "Jane Doe" },
  participant_email: { label: "Participant's email", group: "Person", sample: "jane.doe@example.com" },
  admin_name: { label: "Interviewer's name", group: "Person", sample: "Priya Nair" },
  admin_email: { label: "Invitee's email", group: "Person", sample: "priya.nair@example.com" },
  session_date: { label: "Session date", group: "Session", sample: "Monday, July 20, 2026" },
  session_time: { label: "Session time", group: "Session", sample: "10:30 AM" },
  time_zone: { label: "Time zone", group: "Session", sample: "Nairobi time (GMT+3)" },
  old_session_date: { label: "Previous date", group: "Session", sample: "Friday, July 17, 2026" },
  old_session_time: { label: "Previous time", group: "Session", sample: "2:00 PM" },
  reminder_label: { label: "Reminder name", group: "Session", sample: "24 Hour Reminder" },
  meeting_platform_label: { label: "Meeting platform", group: "Session", sample: "Microsoft Teams" },
  zoom_account_label: { label: "Zoom account name", group: "Session", sample: "Zoom account 1" },
  zoom_account_email: { label: "Zoom account email", group: "Session", sample: "zoom1@example.com" },
  pin: { label: "Verification code", group: "Session", sample: "123456" },
  booking_link: { label: "Booking link", group: "Links", sample: "https://example.com/book/senior-pm" },
  manage_booking_link: { label: "Manage booking link", group: "Links", sample: "https://example.com/manage/abc123" },
  meeting_link: { label: "Meeting link", group: "Links", sample: "https://example.com/meeting/abc123" },
  project_name: { label: "Project name", group: "Company", sample: "Senior PM — Round 1 Interview" },
  company_name: { label: "Company name", group: "Company", sample: "Career Connections" },
  // Known to older templates, but no email supplies a value.
  availability_period: { label: "Availability period", group: "Session", sample: "" },
  company_logo: { label: "Company logo", group: "Company", sample: "" },
};

function pick(keys: string[], labels: Record<string, string> = {}): EmailField[] {
  return keys.map((key) => ({ key, ...FIELDS[key], ...(labels[key] ? { label: labels[key] } : {}) }));
}

const BOOKING = [
  "participant_name", "participant_email", "admin_name", "session_date", "session_time", "time_zone",
  "meeting_platform_label", "manage_booking_link", "project_name", "company_name",
];

/** Emails the app sends from a template. */
export const EMAIL_TYPES: EmailType[] = [
  {
    // lib/data/participants.ts sendParticipantInvitation
    category: "participant_invitation", label: "Participant invitation", audiences: ["participant"],
    sentTo: "Sent to people you invite to book a session.",
    fields: pick(["participant_name", "time_zone", "booking_link", "project_name", "company_name"]),
    linkFields: ["booking_link"],
  },
  {
    // lib/data/bookings.ts sendNotification
    category: "booking_confirmation", label: "Booking confirmation", audiences: ["participant", "admin", "super_admin"],
    sentTo: "Sent when a session is booked, and again once the meeting link is ready.",
    fields: pick([...BOOKING, "zoom_account_label", "zoom_account_email", "booking_link", "meeting_link"]),
    linkFields: ["manage_booking_link", "booking_link"],
  },
  {
    category: "reschedule_notice", label: "Reschedule notice", audiences: ["participant"],
    sentTo: "Sent when a session moves. The participant, interviewer and owner all get this same email.",
    fields: pick([...BOOKING, "old_session_date", "old_session_time"]),
    linkFields: ["manage_booking_link"],
  },
  {
    category: "cancellation_notice", label: "Cancellation notice", audiences: ["participant"],
    sentTo: "Sent when a session is cancelled. The participant, interviewer and owner all get this same email.",
    fields: pick(BOOKING),
    linkFields: ["manage_booking_link"],
  },
  {
    // lib/data/reminders.ts
    category: "reminder", label: "Reminder", audiences: ["participant"],
    sentTo: "Sent to the participant before their session, at the times set on the project.",
    fields: pick([
      "participant_name", "admin_name", "session_date", "session_time", "time_zone", "reminder_label",
      "manage_booking_link", "project_name", "company_name",
    ]),
    linkFields: ["manage_booking_link"],
  },
  {
    // lib/data/waitlist.ts
    category: "waitlist_offer", label: "Waitlist offer", audiences: ["participant"],
    sentTo: "Sent to the next person on the waitlist when a time opens up.",
    fields: pick(
      ["participant_name", "session_date", "session_time", "time_zone", "booking_link", "project_name", "company_name"],
      { booking_link: "Claim this time link" },
    ),
    linkFields: ["booking_link"],
  },
  {
    // lib/data/admins.ts
    category: "admin_invitation", label: "Admin invitation", audiences: ["admin"],
    sentTo: "Sent when someone who already has a password is added to a project. New people get a fixed set-up email instead.",
    fields: pick(
      ["admin_name", "admin_email", "booking_link", "project_name", "company_name"],
      { admin_name: "Invitee's name", booking_link: "Sign-in link" },
    ),
    linkFields: ["booking_link"],
  },
  {
    // lib/data/meetings.ts notifyOwnerAndAudit
    category: "zoom_fallback_to_teams", label: "Zoom alert: moved to Teams", audiences: ["super_admin"],
    sentTo: "Sent to the project owner when Zoom was unavailable and Teams was used instead.",
    fields: pick(
      ["admin_name", "participant_name", "session_date", "session_time", "time_zone", "meeting_platform_label",
        "manage_booking_link", "booking_link", "project_name", "company_name"],
      { admin_name: "Owner's name" },
    ),
    linkFields: ["manage_booking_link", "booking_link"],
  },
  {
    category: "zoom_pool_full_no_fallback", label: "Zoom alert: no meeting link", audiences: ["super_admin"],
    sentTo: "Sent to the project owner when a session has no meeting link and needs attention.",
    fields: pick(
      ["admin_name", "participant_name", "session_date", "session_time", "time_zone", "meeting_platform_label",
        "manage_booking_link", "booking_link", "project_name", "company_name"],
      { admin_name: "Owner's name" },
    ),
    linkFields: ["manage_booking_link", "booking_link"],
  },
];

// Editable by direct link, but not offered when creating or listing templates:
// participants cannot manage a booking if this email loses its code.
const VERIFICATION_PIN: EmailType = {
  category: "verification_pin", label: "Verification code", audiences: ["participant"],
  sentTo: "Sent when a participant asks for a code to manage their booking.",
  fields: pick(["participant_name", "pin", "project_name", "company_name"]),
  linkFields: [],
};

export function getEmailType(category: string): EmailType | undefined {
  return [...EMAIL_TYPES, VERIFICATION_PIN].find((t) => t.category === category);
}

/** True when the sender picks a different template per audience. */
export function variesByAudience(category: string): boolean {
  return (getEmailType(category)?.audiences.length ?? 0) > 1;
}

export function fieldsFor(category: string, audience: string): EmailField[] {
  const fields = getEmailType(category)?.fields ?? pick(Object.keys(FIELDS));
  // Participants are sent the Zoom host account too, but it is internal.
  return audience === "participant" ? fields.filter((f) => !f.key.startsWith("zoom_account")) : fields;
}

export function fieldLabel(key: string, category: string): string {
  return getEmailType(category)?.fields.find((f) => f.key === key)?.label
    ?? FIELDS[key]?.label
    ?? key.replace(/_/g, " ");
}

/** Sample values for exactly the fields this email receives, plus its on/off flags. */
export function sampleContext(category: string, audience: string): Record<string, string> {
  const values = Object.fromEntries((getEmailType(category)?.fields ?? []).map((f) => [f.key, f.sample]));
  return {
    ...values,
    is_feedback: "",
    has_meeting_link: "true",
    no_meeting_link: "",
    no_zoom_account: audience === "super_admin" ? "" : "true",
  };
}

/** Why a line is optional, in plain words, keyed by the flag that hides it. */
export const OPTIONAL_LINE_NOTES: Record<string, string> = {
  is_feedback: "Hidden from participants in feedback sessions",
  has_meeting_link: "Only while the meeting link is pending",
  no_meeting_link: "Only once the meeting link is ready",
  no_zoom_account: "Only when a Zoom account is used",
};

// ---------------------------------------------------------------------------
// Checks before saving
// ---------------------------------------------------------------------------

const ESSENTIALS: Record<string, { anyOf: string[]; message: string }[]> = {
  participant_invitation: [
    { anyOf: ["booking_link"], message: "This invitation has no sign-up link, so the recipient can't accept." },
  ],
  booking_confirmation: [
    { anyOf: ["session_date"], message: "This confirmation doesn't say which day the session is." },
    { anyOf: ["session_time"], message: "This confirmation doesn't say what time the session is." },
    { anyOf: ["manage_booking_link"], message: "There is no manage booking link, so the recipient can't change or cancel." },
  ],
  reschedule_notice: [
    { anyOf: ["session_date"], message: "This notice doesn't give the new date." },
    { anyOf: ["session_time"], message: "This notice doesn't give the new time." },
  ],
  cancellation_notice: [
    { anyOf: ["session_date"], message: "This notice doesn't say which session was cancelled. Add the session date." },
  ],
  reminder: [
    { anyOf: ["session_date"], message: "This reminder doesn't say which day the session is." },
    { anyOf: ["session_time"], message: "This reminder doesn't say what time the session is." },
    { anyOf: ["manage_booking_link", "meeting_link"], message: "This reminder has no link to the session." },
  ],
  waitlist_offer: [
    { anyOf: ["booking_link"], message: "This offer has no claim link, so the recipient can't take the time." },
  ],
  admin_invitation: [
    { anyOf: ["booking_link"], message: "This invitation has no sign-in link, so the invitee has no way in from the email." },
  ],
  zoom_pool_full_no_fallback: [
    { anyOf: ["manage_booking_link"], message: "This alert has no manage booking link, so the owner can't open the session." },
  ],
  verification_pin: [
    { anyOf: ["pin"], message: "This email doesn't include the verification code, so participants can't manage their booking." },
  ],
};

const FLAGS = new Set(["is_feedback", "has_meeting_link", "no_meeting_link", "has_zoom_account", "no_zoom_account"]);

export function findProblems(category: string, subject: string, bodyHtml: string): string[] {
  const received = new Set((getEmailType(category)?.fields ?? []).map((f) => f.key));
  const used = new Set([...`${subject} ${bodyHtml}`.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]));
  const problems = (ESSENTIALS[category] ?? [])
    .filter((rule) => !rule.anyOf.some((key) => used.has(key)))
    .map((rule) => rule.message);

  // Older templates use links that this email receives but the menu no longer
  // offers, because some open the manage page rather than what the name says.
  const alsoSupplied = ["reminder", "reschedule_notice", "cancellation_notice"].includes(category)
    ? ["booking_link", "meeting_link"]
    : [];
  const unknown = [...used].filter((k) => !received.has(k) && !alsoSupplied.includes(k) && !FLAGS.has(k));
  if (received.size > 0) {
    for (const key of unknown) {
      problems.push(`“${fieldLabel(key, category)}” isn't available in this email, so the recipient would see a gap or a code.`);
    }
  }
  if (/<a(?![^>]*href="[^"]+")[^>]*>/.test(bodyHtml)) {
    problems.push("A button or link doesn't go anywhere yet. Choose where it goes.");
  }
  return problems;
}
