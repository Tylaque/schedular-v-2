// What the booking pages and the coach's screens need to know about consent.
// Safe to use in the browser.

/** What someone ticked, with the exact wording they were shown. */
export type ConsentAnswers = {
  termsId?: string;
  recording?: { textId: string; allow: boolean };
};

export type PrivacyNotice = { summary: string; bodyHtml: string; contactEmail: string | null };

/** What to ask on a booking page. Anything null isn't asked or shown. */
export type ConsentForm = {
  terms: { id: string; title: string; bodyHtml: string } | null;
  recording: { id: string; purpose: string } | null;
  privacy: PrivacyNotice | null;
  /** The signed-in team member's own address. They can't answer for anyone else. */
  teamEmail: string | null;
};

export type ConsentRefusal = "terms_required" | "wording_changed";

export const CONSENT_MESSAGES: Record<ConsentRefusal, (terms: string) => string> = {
  terms_required: (terms) => `Please tick the box to agree to the ${terms}.`,
  wording_changed: () => "This wording has just been updated. Please read it and choose again.",
};

/** A session's answers, as the coach should see them. */
export type SessionConsent = {
  canRecord: boolean;
  /** Why, in a few words. */
  recording: string;
  withdrawn: boolean;
  /** Zoom will still start recording by itself, although it shouldn't. */
  zoomStillOn: boolean;
  /** null: this project doesn't ask. */
  terms: "agreed" | "pending" | "not_asked" | null;
};

/** What the box says until a project writes its own. */
export const RECORDING_PURPOSE = "Recordings are kept for our records and may be shared later if needed.";

export const TERMS_PENDING = "Terms not agreed yet";
export const ZOOM_STILL_ON = "Zoom is still set to record by itself. Please stop it when the session starts.";

export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export type PrivacyInput = { summary: string; bodyHtml: string; contactEmail: string };

export type ConsentSettingsInput = {
  termsRequired: boolean;
  /** Only sent while the switch is on. Switching off keeps every version. */
  terms?: { title: string; bodyHtml: string };
  recordingPermission: boolean;
  recordingPurpose?: string;
};
