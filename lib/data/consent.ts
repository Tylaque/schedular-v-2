// Terms, recording permission and the privacy notice: the wording, who agreed to
// which version, and what the coach is shown.
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/data/audit";
import { cleanConsentHtml, consentPlainText } from "@/lib/consent-html";
import type {
  ConsentAnswers, ConsentForm, ConsentRefusal, ConsentSettingsInput, PrivacyInput, PrivacyNotice, SessionConsent,
} from "@/lib/consent";
import type { ConsentChoice, ConsentText, ConsentTextKind, Prisma } from "@prisma/client";

type Client = Prisma.TransactionClient;

export const consentEmail = (email: string) => email.trim().toLowerCase();

export function currentText(projectId: string, kind: "terms" | "recording", client: Client = db): Promise<ConsentText | null> {
  return client.consentText.findFirst({ where: { projectId, kind }, orderBy: { version: "desc" } });
}

async function hasAgreed(client: Client, projectId: string, email: string, textId: string): Promise<boolean> {
  const record = await client.consentRecord.findFirst({
    where: { projectId, participantEmail: consentEmail(email), purpose: "terms", textId, choice: "given" },
    select: { id: true },
  });
  return record !== null;
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------

/**
 * What a booking page should ask. Pass `knownEmail` only where the link proves
 * who they are: they aren't asked again about terms they have agreed to. On the
 * public page that would show strangers who has booked before.
 */
export async function getConsentForm(
  projectId: string,
  { knownEmail, teamEmail = null }: { knownEmail?: string; teamEmail?: string | null } = {},
): Promise<ConsentForm> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { termsRequired: true, recordingPermission: true },
  });
  const [terms, recording, privacy] = await Promise.all([
    project?.termsRequired ? currentText(projectId, "terms") : null,
    project?.recordingPermission ? currentText(projectId, "recording") : null,
    getPublishedPrivacy(),
  ]);
  const agreed = terms && knownEmail ? await hasAgreed(db, projectId, knownEmail, terms.id) : false;
  return {
    terms: terms && !agreed ? { id: terms.id, title: terms.title, bodyHtml: terms.bodyHtml } : null,
    recording: recording && { id: recording.id, purpose: recording.summary },
    privacy,
    teamEmail,
  };
}

type Answered = {
  booking: { termsVersion: number | null; termsPending: boolean; recordingChoice: ConsentChoice | null };
  records: { textId: string; purpose: ConsentTextKind; version: number; choice: ConsentChoice }[];
};

/**
 * Checks what someone sent against the wording that applies now. Call it inside
 * the transaction that saves the booking, after locking the project.
 *
 * `askedBy: "team"` is a team member booking for someone else: whatever they
 * sent is ignored, and the participant is asked instead.
 */
export async function checkAnswers(client: Client, input: {
  projectId: string;
  email: string;
  answers?: ConsentAnswers;
  askedBy: "participant" | "team";
  /** They came from a link that only this person was sent. */
  known: boolean;
  /** Joining a waitlist: recording is asked when they take a place. */
  termsOnly?: boolean;
}): Promise<Answered | { refused: ConsentRefusal }> {
  const { projectId, answers, askedBy } = input;
  const project = await client.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { termsRequired: true, recordingPermission: true },
  });
  const out: Answered = { booking: { termsVersion: null, termsPending: false, recordingChoice: null }, records: [] };

  const terms = project.termsRequired ? await currentText(projectId, "terms", client) : null;
  if (terms) {
    if ((askedBy === "team" || input.known) && (await hasAgreed(client, projectId, input.email, terms.id))) {
      out.booking.termsVersion = terms.version;
    } else if (askedBy === "team") {
      out.booking.termsPending = true;
    } else if (typeof answers?.termsId !== "string") {
      return { refused: "terms_required" };
    } else if (answers.termsId !== terms.id) {
      return { refused: "wording_changed" };
    } else {
      out.booking.termsVersion = terms.version;
      out.records.push({ textId: terms.id, purpose: "terms", version: terms.version, choice: "given" });
    }
  }

  // Nothing sent means the question wasn't shown, which isn't the same as "no".
  const answer = askedBy === "participant" && !input.termsOnly ? answers?.recording : undefined;
  const recording = answer && project.recordingPermission ? await currentText(projectId, "recording", client) : null;
  if (answer && recording) {
    if (answer.textId !== recording.id) return { refused: "wording_changed" };
    const choice = answer.allow === true ? "given" : "declined";
    out.booking.recordingChoice = choice;
    out.records.push({ textId: recording.id, purpose: "recording", version: recording.version, choice });
  }
  return out;
}

export async function saveRecords(client: Client, person: {
  projectId: string;
  bookingId?: string;
  waitlistEntryId?: string;
  name: string;
  email: string;
  source: "booking" | "personal_link" | "waitlist" | "waitlist_claim" | "booking_page";
}, records: Answered["records"]): Promise<void> {
  if (records.length === 0) return;
  const { name, email, ...rest } = person;
  await client.consentRecord.createMany({
    data: records.map((r) => ({ ...rest, ...r, participantName: name, participantEmail: consentEmail(email) })),
  });
}

/** Someone agreeing from their booking page, after a team member booked for them. */
export async function agreeToTerms(bookingId: string, termsId: string): Promise<{ ok: true } | { ok: false; reason: "wording_changed" | "changed" }> {
  return db.$transaction(async (tx) => {
    const booking = await tx.booking.findUnique({
      where: { id: bookingId },
      select: { projectId: true, participantName: true, participantEmail: true, termsPending: true },
    });
    if (!booking) return { ok: false as const, reason: "changed" as const };
    if (!booking.termsPending) return { ok: true as const };
    const terms = await currentText(booking.projectId, "terms", tx);
    if (!terms || terms.id !== termsId) return { ok: false as const, reason: "wording_changed" as const };
    // Only the first of two quick presses is recorded.
    const { count } = await tx.booking.updateMany({
      where: { id: bookingId, termsPending: true, status: { in: ["confirmed", "completed"] } },
      data: { termsPending: false, termsVersion: terms.version },
    });
    if (count === 0) return { ok: false as const, reason: "changed" as const };
    await saveRecords(tx, {
      projectId: booking.projectId, bookingId, name: booking.participantName, email: booking.participantEmail, source: "booking_page",
    }, [{ textId: terms.id, purpose: "terms", version: terms.version, choice: "given" }]);
    return { ok: true as const };
  });
}

// ---------------------------------------------------------------------------
// What the coach sees
// ---------------------------------------------------------------------------

type StatusRow = {
  id: string; choice: ConsentChoice | null; termsPending: boolean; termsVersion: number | null;
  termsRequired: boolean; allowed: boolean; othersNo: boolean; zoomOn: boolean;
};

/**
 * Each booking's answers. In a group session, everyone in it must have said yes
 * before it can be recorded.
 */
export async function getSessionConsent(bookingIds: string[]): Promise<Map<string, SessionConsent>> {
  if (bookingIds.length === 0) return new Map();
  const rows = await db.$queryRaw<StatusRow[]>`
    SELECT b."id", b."recordingChoice"::text AS "choice", b."termsPending", b."termsVersion",
           p."termsRequired", p."recordingPermission" AS "allowed",
           (b."zoomMeetingId" IS NOT NULL AND b."zoomAutoRecord" IS DISTINCT FROM false) AS "zoomOn",
           EXISTS (
             SELECT 1 FROM "Booking" o
             WHERE o."adminId" = b."adminId" AND o."dateKey" = b."dateKey" AND o."time" = b."time"
               AND o."projectId" = b."projectId" AND o."id" <> b."id"
               AND o."status" IN ('confirmed', 'completed')
               AND o."recordingChoice" IS DISTINCT FROM 'given'
           ) AS "othersNo"
    FROM "Booking" b JOIN "Project" p ON p."id" = b."projectId"
    WHERE b."id" = ANY(${bookingIds})`;
  return new Map(rows.map((r) => {
    const canRecord = r.choice === "given" && r.allowed && !r.othersNo;
    const recording =
      r.choice === "withdrawn" ? "Permission withdrawn"
      : r.choice === "declined" ? "They said no"
      : r.choice === null ? "Not asked"
      : !r.allowed ? "Recording is off for this project"
      : r.othersNo ? "Not everyone has said yes"
      : "They said yes";
    const terms = r.termsRequired && r.termsPending ? "pending" : r.termsVersion !== null ? "agreed" : r.termsRequired ? "not_asked" : null;
    return [r.id, { canRecord, recording, withdrawn: r.choice === "withdrawn", zoomStillOn: r.zoomOn && !canRecord, terms }];
  }));
}

// ---------------------------------------------------------------------------
// A project's wording
// ---------------------------------------------------------------------------

export async function getConsentSettings(projectId: string) {
  const [project, terms, recording] = await Promise.all([
    db.project.findUniqueOrThrow({ where: { id: projectId }, select: { termsRequired: true, recordingPermission: true } }),
    currentText(projectId, "terms"),
    currentText(projectId, "recording"),
  ]);
  return {
    ...project,
    terms: terms && { title: terms.title, bodyHtml: terms.bodyHtml, version: terms.version, savedAt: terms.createdAt.toISOString() },
    recordingPurpose: recording?.summary ?? "",
  };
}
export type ConsentSettings = Awaited<ReturnType<typeof getConsentSettings>>;

/** Why these settings can't be saved, in words the person can act on. */
export function consentSettingsProblem(input: ConsentSettingsInput): string | null {
  if (input.termsRequired) {
    const title = String(input.terms?.title ?? "").trim();
    const html = String(input.terms?.bodyHtml ?? "");
    if (!title) return "Give the terms a name, such as Participant Terms.";
    if (title.length > 80) return "Please keep the terms' name under 80 characters.";
    if (html.length > 200_000) return "The terms are too long. Please shorten them.";
    if (!consentPlainText(cleanConsentHtml(html))) return "Write the terms people will agree to.";
  }
  if (input.recordingPermission) {
    const purpose = String(input.recordingPurpose ?? "").trim();
    if (!purpose) return "Say what recordings are used for.";
    if (purpose.length > 300) return "Please keep what recordings are used for under 300 characters.";
  }
  return null;
}

/** Saves the switches, and a new version of any wording that changed. Check consentSettingsProblem first. */
export async function saveConsentSettings(
  projectId: string, input: ConsentSettingsInput, actor: { id: string; name: string },
): Promise<{ recordingSwitched: boolean }> {
  const saved: { kind: ConsentTextKind; version: number }[] = [];
  const before = await db.$transaction(async (tx) => {
    // Bookings hold a shared lock on the project, so none can straddle a change of wording.
    await tx.$queryRaw`SELECT 1 FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;
    const saveText = async (kind: "terms" | "recording", text: { title: string; summary: string; bodyHtml: string }) => {
      const last = await currentText(projectId, kind, tx);
      if (last && last.title === text.title && last.summary === text.summary && last.bodyHtml === text.bodyHtml) return;
      const version = (last?.version ?? 0) + 1;
      await tx.consentText.create({ data: { projectId, kind, version, ...text, savedBy: actor.name, publishedAt: new Date() } });
      saved.push({ kind, version });
    };
    if (input.termsRequired && input.terms) {
      await saveText("terms", { title: input.terms.title.trim(), summary: "", bodyHtml: cleanConsentHtml(input.terms.bodyHtml) });
    }
    if (input.recordingPermission && input.recordingPurpose) {
      await saveText("recording", { title: "", summary: input.recordingPurpose.trim(), bodyHtml: "" });
    }
    const old = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { termsRequired: true, recordingPermission: true } });
    const flags = { termsRequired: input.termsRequired === true, recordingPermission: input.recordingPermission === true };
    if (old.termsRequired !== flags.termsRequired || old.recordingPermission !== flags.recordingPermission) {
      await tx.project.update({ where: { id: projectId }, data: flags });
    }
    return old;
  });
  for (const text of saved) {
    await recordAudit({
      action: "consent_wording_saved", actorType: "admin", actorId: actor.id, actorLabel: actor.name,
      entityType: "Project", entityId: projectId, projectId, afterState: text,
    });
  }
  return { recordingSwitched: before.recordingPermission !== (input.recordingPermission === true) };
}

// ---------------------------------------------------------------------------
// The privacy notice (one for the whole organisation)
// ---------------------------------------------------------------------------

const PRIVACY_DRAFT = "privacy-draft";

function latestPrivacy(client: Client = db) {
  return client.consentText.findFirst({ where: { kind: "privacy", version: { gt: 0 } }, orderBy: { version: "desc" } });
}

export async function getPublishedPrivacy(): Promise<(PrivacyNotice & { version: number; publishedAt: Date | null }) | null> {
  const text = await latestPrivacy();
  return text && {
    summary: text.summary, bodyHtml: text.bodyHtml, contactEmail: text.contactEmail, version: text.version, publishedAt: text.publishedAt,
  };
}

export async function getPrivacyDraft(): Promise<PrivacyInput> {
  const draft = await db.consentText.findUnique({ where: { id: PRIVACY_DRAFT } });
  return { summary: draft?.summary ?? "", bodyHtml: draft?.bodyHtml ?? "", contactEmail: draft?.contactEmail ?? "" };
}

function cleanPrivacy(input: PrivacyInput) {
  return {
    summary: String(input.summary ?? "").trim(),
    bodyHtml: cleanConsentHtml(String(input.bodyHtml ?? "")),
    contactEmail: String(input.contactEmail ?? "").trim(),
  };
}

function privacyProblem(text: PrivacyInput, publishing: boolean): string | null {
  if (text.summary.length > 200) return "Please keep the short line under 200 characters.";
  if (text.bodyHtml.length > 200_000) return "The notice is too long. Please shorten it.";
  if (text.contactEmail && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(text.contactEmail)) return "Please check the contact email address.";
  if (!publishing) return null;
  if (!text.summary) return "Write the short line that people see above the Book button.";
  if (!consentPlainText(text.bodyHtml)) return "Write the full notice.";
  if (!text.contactEmail) return "Add a contact email address.";
  const all = `${text.summary} ${consentPlainText(text.bodyHtml)}`;
  if (/\[[^\]]+\]/.test(all) || /\bDRAFT\b/.test(all)) {
    return "This is still a draft. Fill in the parts in [square brackets] and remove the DRAFT line, then publish.";
  }
  return null;
}

/** Saves the draft and, if asked, publishes it as a new version. */
export async function savePrivacy(
  input: PrivacyInput, publish: boolean, actor: { id: string; name: string },
): Promise<{ ok: true; version: number | null } | { ok: false; reason: string }> {
  const text = cleanPrivacy(input);
  const problem = privacyProblem(text, publish);
  if (problem) return { ok: false, reason: problem };

  const { version, isNew } = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('privacy-notice'))`;
    await tx.consentText.upsert({
      where: { id: PRIVACY_DRAFT },
      create: { id: PRIVACY_DRAFT, kind: "privacy", version: 0, title: "Privacy notice", ...text, savedBy: actor.name },
      update: { ...text, savedBy: actor.name },
    });
    const last = await latestPrivacy(tx);
    if (!publish) return { version: last?.version ?? null, isNew: false };
    if (last && last.summary === text.summary && last.bodyHtml === text.bodyHtml && last.contactEmail === text.contactEmail) {
      return { version: last.version, isNew: false };
    }
    const next = (last?.version ?? 0) + 1;
    await tx.consentText.create({
      data: { kind: "privacy", version: next, title: "Privacy notice", ...text, savedBy: actor.name, publishedAt: new Date() },
    });
    return { version: next, isNew: true };
  });
  if (isNew) {
    await recordAudit({
      action: "privacy_notice_published", actorType: "admin", actorId: actor.id, actorLabel: actor.name,
      entityType: "ConsentText", entityId: `privacy-${version}`, afterState: { version },
    });
  }
  return { ok: true, version };
}
