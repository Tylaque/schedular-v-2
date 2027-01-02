// Consent at booking: who is asked, what is recorded, what the coach sees, and when Zoom records.
const assert = require("node:assert/strict");
const { test, before, beforeEach, after } = require("node:test");
const { s, db, day, runtime, person, makeProject, until, quiet, cleanUp } = require("./fake-graph.cjs");
const { confirmBookingAction, joinWaitlistAction, claimWaitlistOfferAction, savePrivacyNoticeAction, stopZoomRecordingsAction, updateProjectAction } = require("../lib/actions.ts");
const { agreeToTermsAction, setRecordingPermissionAction } = require("../app/manage/[bookingId]/actions.ts");
const { rescheduleBookingTime } = require("../lib/data/bookings.ts");
const { offerNextWaitlistEntry } = require("../lib/data/waitlist.ts");
const consent = require("../lib/data/consent.ts");
const recording = require("../lib/data/recording.ts");
const { sendTermsReminders } = require("../lib/data/consent-emails.ts");
const { signManageToken, signManageAdminToken } = require("../lib/manage-token.ts");
const { signWaitlistClaimToken } = require("../lib/waitlist-claim-token.ts");
const { RECORDING_PURPOSE } = require("../lib/consent.ts");
const { cleanConsentHtml } = require("../lib/consent-html.ts");
const { addParagraph } = require("../lib/email-extras.ts");
const { EMAIL_TYPES } = require("../lib/email-fields.ts");
const { starterTemplate } = require("../lib/email-starters.ts");
const { __resetRateLimitsForTests } = require("../lib/rate-limit.ts");

/** Zoom: whether each meeting records by itself, and every call made. */
const zoom = { meetings: new Map(), calls: [], broken: false };
const graphFetch = globalThis.fetch;
const actor = { id: "tester", name: "Tess Tester" };
const on = { termsRequired: true, terms: { title: "Participant Terms", bodyHtml: "<p>Be kind.</p>" }, recordingPermission: true, recordingPurpose: RECORDING_PURPOSE };
let owner, host, boss, off, teams, zoomed, privacyBefore;

const setUp = (project, extra = {}) => consent.saveConsentSettings(project.id, { ...on, ...extra }, actor);
const text = (project, kind) => consent.currentText(project.id, kind);
const status = async (id) => (await consent.getSessionConsent([id])).get(id);
const row = (id) => db.booking.findUnique({ where: { id } });
const records = (where) => db.consentRecord.findMany({ where, orderBy: { createdAt: "asc" } });
const mail = (name) => `${name}-${s}@example.test`;
const emailsTo = (email, from = 0) => runtime.emailSends.slice(from).filter((e) => e.to === email);
const signIn = (p) => { runtime.session = p && { user: { id: p.id, name: p.name, email: p.email, role: p.role }, expires: new Date(Date.now() + 60000).toISOString() }; };

let slot = 0;
const nextSlot = () => { const n = slot++; return { dateKey: day(4 + Math.floor(n / 46)), time: `${String(Math.floor((n % 46) / 2)).padStart(2, "0")}:${n % 2 ? "30" : "00"}` }; };
const answers = async (project, allow) => ({ termsId: (await text(project, "terms"))?.id, recording: { textId: (await text(project, "recording"))?.id, allow } });
async function book(project, who, sent, extra = {}) {
  const result = await confirmBookingAction({ projectId: project.id, participantName: "Pat Jones", participantEmail: mail(who), ...nextSlot(), consent: sent, ...extra });
  return { result, booking: result.ok ? await db.booking.findFirst({ where: { projectId: project.id, participantEmail: extra.participantEmail ?? mail(who) }, orderBy: { createdAt: "desc" } }) : null };
}
/** Puts someone straight into a session with its own Zoom meeting. */
async function insert(project, name, when, extra = {}) {
  const zoomMeetingId = `m-${name}-${s}`;
  zoom.meetings.set(zoomMeetingId, extra.zoomAutoRecord === false ? "none" : "cloud");
  return db.booking.create({ data: { projectId: project.id, adminId: host.id, participantName: name, participantEmail: mail(name.toLowerCase()), ...when, meetingPlatform: "zoom", zoomMeetingId, ...extra } });
}

before(async () => {
  Object.assign(process.env, { ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b", ZOOM_CLIENT_SECRET: "c" });
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes("api.zoom.us")) return graphFetch(url, init);
    if (String(url).includes("/oauth/token")) return new Response(JSON.stringify({ access_token: "z" }));
    const body = init.body && JSON.parse(init.body);
    zoom.calls.push({ method: init.method, url: String(url), body });
    if (zoom.broken) return new Response("{}", { status: 500 });
    if (init.method === "POST") {
      const id = 9000 + zoom.meetings.size;
      zoom.meetings.set(String(id), body.settings.auto_recording);
      return new Response(JSON.stringify({ id, join_url: "https://zoom.example/j/1" }), { status: 201 });
    }
    if (body?.settings) zoom.meetings.set(String(url).split("/").pop(), body.settings.auto_recording);
    return new Response(null, { status: 204 });
  };
  privacyBefore = await db.consentText.findUnique({ where: { id: "privacy-draft" } });
  owner = await person("Olive Owner", { microsoft: true, role: "super_admin" });
  boss = await person("Bea Boss", { role: "org_owner" });
  host = await person("Hal Host");
  off = await makeProject(owner, [host], { meetingPlatformPreference: "zoom" });
  teams = await makeProject(owner, [host], { sessionCapacity: 3 });
  zoomed = await makeProject(owner, [host], { meetingPlatformPreference: "zoom" });
  await setUp(teams); await setUp(zoomed);
  await db.zoomAccount.create({ data: { label: "Pool", zoomUserId: `z-${s}`, zoomEmail: `z-${s}@example.test` } });
  for (const p of [off, teams, zoomed]) for (const type of EMAIL_TYPES) for (const audience of type.audiences)
    await db.emailTemplate.create({ data: { category: type.category, audience, projectId: p.id, ...starterTemplate(type.category, audience) } });
});
beforeEach(() => { __resetRateLimitsForTests(); zoom.broken = false; signIn(null); runtime.headerValues = { "x-forwarded-for": "203.0.113.9" }; });
after(async () => {
  await quiet();
  await db.zoomAccount.deleteMany({ where: { zoomUserId: `z-${s}` } });
  await db.consentRecord.deleteMany({ where: { projectId: { in: [off.id, teams.id, zoomed.id] } } });
  await db.consentText.deleteMany({ where: { OR: [{ projectId: { in: [off.id, teams.id, zoomed.id] } }, { kind: "privacy", version: { gt: 0 } }] } });
  if (privacyBefore) { const { id, ...data } = privacyBefore; await db.consentText.update({ where: { id }, data }); }
  await cleanUp();
  await db.$disconnect();
});

test("everything is off by default: nothing is asked, bookings work as before, and Zoom doesn't record", async () => {
  assert.deepEqual([off.termsRequired, off.recordingPermission], [false, false]);
  const form = await consent.getConsentForm(off.id);
  assert.deepEqual([form.terms, form.recording], [null, null]);
  const { booking } = await book(off, "plain", undefined);
  assert.deepEqual(await status(booking.id), { canRecord: false, recording: "Not asked", withdrawn: false, zoomStillOn: false, terms: null });
  assert.equal(zoom.meetings.get(booking.zoomMeetingId), "none");
  // Sending answers nobody asked for records nothing.
  const extra = await book(off, "plain", await answers(zoomed, true));
  assert.equal(extra.booking.recordingChoice, null);
  assert.equal((await records({ projectId: off.id })).length, 0);
  for (const person of [host, owner]) for (const email of emailsTo(person.email)) assert.match(email.html, /Do not record<\/strong> \(Not asked\)/);
  for (const email of emailsTo(mail("plain"))) assert.doesNotMatch(email.html, /record|One more step/i);
});

test("the server refuses a booking or waitlist place without the current terms", async () => {
  const good = await answers(teams, false);
  for (const bad of [undefined, {}, { termsId: null }, { termsId: true }, { recording: good.recording }]) {
    assert.deepEqual((await book(teams, "refused", bad)).result, { ok: false, reason: "terms_required" });
    assert.deepEqual(await joinWaitlistAction({ projectId: teams.id, name: "Pat", email: mail("refused"), consent: bad }), { ok: false, reason: "terms_required" });
  }
  for (const termsId of ["nonsense", (await text(zoomed, "terms")).id, good.recording.textId]) {
    assert.deepEqual((await book(teams, "refused", { ...good, termsId })).result, { ok: false, reason: "wording_changed" });
  }
  assert.equal(await db.booking.count({ where: { participantEmail: mail("refused") } }), 0);
  assert.equal(await db.waitlistEntry.count({ where: { email: mail("refused") } }), 0);
  assert.equal((await records({ participantEmail: mail("refused") })).length, 0);
});

test("purpose, version, choice and time are recorded; only a real yes counts as permission", async () => {
  const yes = await book(teams, "Yes", await answers(teams, true));
  const no = await book(teams, "no", await answers(teams, false));
  const odd = await book(teams, "odd", { ...(await answers(teams, true)), recording: { textId: (await text(teams, "recording")).id, allow: "true" } });
  const silent = await book(teams, "silent", { termsId: (await text(teams, "terms")).id });
  assert.deepEqual([yes, no, odd, silent].map((b) => b.booking.recordingChoice), ["given", "declined", "declined", null]);
  const saved = await records({ bookingId: yes.booking.id });
  assert.deepEqual(saved.map((r) => [r.purpose, r.version, r.choice, r.source, r.participantEmail]).sort(), [
    ["recording", 1, "given", "booking", mail("yes")], ["terms", 1, "given", "booking", mail("yes")]]);
  assert.ok(saved.every((r) => Date.now() - r.createdAt.getTime() < 60000));
  assert.deepEqual([(await status(yes.booking.id)).canRecord, (await status(no.booking.id)).recording, (await status(silent.booking.id)).recording], [true, "They said no", "Not asked"]);
  // Teams too.
  assert.match(emailsTo(host.email).filter((e) => e.html.includes("They said no")).at(-1).html, /Do not record/);
  assert.match(emailsTo(host.email).filter((e) => e.html.includes("They said yes")).at(-1).html, /You can record this session/);
});

test("a saved change is a new version, an unchanged save isn't, and old versions are kept", async () => {
  const p = await makeProject(owner, [host]);
  await setUp(p);
  const first = await text(p, "terms");
  await setUp(p); await consent.saveConsentSettings(p.id, { termsRequired: false, recordingPermission: false }, actor); await setUp(p);
  assert.equal((await text(p, "terms")).id, first.id);
  await setUp(p, { terms: { title: "Participant Terms", bodyHtml: '<h1 style="color:red">New</h1>\n<p onclick="x()">Be <strong>very</strong> kind.<script>alert(1)</script></p><p><br /></p>' } });
  const second = await text(p, "terms");
  assert.deepEqual([second.version, second.bodyHtml, second.savedBy], [2, "<h3>New</h3><p>Be <strong>very</strong> kind.</p>", "Tess Tester"]);
  assert.equal((await db.consentText.findUnique({ where: { id: first.id } })).bodyHtml, "<p>Be kind.</p>");
  assert.equal((await text(p, "recording")).version, 1);
  // Two people saving at once both get a version of their own.
  await Promise.all(["A", "B"].map((x) => setUp(p, { terms: { title: x, bodyHtml: "<p>x</p>" } })));
  assert.equal((await text(p, "terms")).version, 4);
});

test("a personal link asks again only when the terms change; the public page always asks", async () => {
  const p = await makeProject(owner, [host]);
  await setUp(p);
  const pat = await db.participant.create({ data: { projectId: p.id, name: "Pat Jones", email: mail("linked") } });
  const link = { participantId: pat.id };
  assert.deepEqual((await book(p, "linked", {}, link)).result, { ok: false, reason: "terms_required" });
  assert.equal((await book(p, "linked", await answers(p, false), link)).result.ok, true);
  assert.equal((await consent.getConsentForm(p.id, { knownEmail: pat.email })).terms, null);
  const again = await book(p, "linked", { recording: (await answers(p, true)).recording }, link);
  assert.deepEqual([again.booking.termsVersion, again.booking.termsPending, again.booking.recordingChoice], [1, false, "given"]);
  assert.deepEqual((await book(p, "linked", {})).result, { ok: false, reason: "terms_required" }, "the public page");
  await setUp(p, { terms: { title: "Participant Terms", bodyHtml: "<p>New.</p>" } });
  assert.notEqual((await consent.getConsentForm(p.id, { knownEmail: pat.email })).terms, null);
  assert.deepEqual((await book(p, "linked", {}, link)).result, { ok: false, reason: "terms_required" });
  assert.equal((await row(again.booking.id)).termsVersion, 1, "existing bookings carry on");
});

test("waitlist: terms when joining, recording when taking the place, and a refusal keeps the offer", async () => {
  const p = await makeProject(owner, [host]);
  await db.emailTemplate.create({ data: { category: "waitlist_offer", audience: "participant", projectId: p.id, ...starterTemplate("waitlist_offer", "participant") } });
  await setUp(p);
  const join = (who, sent) => joinWaitlistAction({ projectId: p.id, name: "Wen", email: mail(who), consent: sent });
  assert.deepEqual(await join("wen", await answers(p, true)), { ok: true });
  const entry = await db.waitlistEntry.findFirst({ where: { email: mail("wen") } });
  assert.deepEqual((await records({ waitlistEntryId: entry.id })).map((r) => [r.purpose, r.source]), [["terms", "waitlist"]]);
  const offer = async () => { const when = nextSlot(); await offerNextWaitlistEntry(p.id, when.dateKey, when.time); return db.waitlistEntry.findUnique({ where: { id: entry.id } }); };
  const token = (e) => signWaitlistClaimToken(e.id, e.expiresAt);
  let open = await offer();
  assert.equal((await consent.getConsentForm(p.id, { knownEmail: open.email })).terms, null, "already agreed");
  await setUp(p, { terms: { title: "Participant Terms", bodyHtml: "<p>Newer.</p>" } });
  assert.deepEqual(await claimWaitlistOfferAction(open.id, token(open), undefined, {}), { ok: false, reason: "terms_required" });
  assert.equal((await db.waitlistEntry.findUnique({ where: { id: open.id } })).status, "offered");
  assert.deepEqual(await claimWaitlistOfferAction(open.id, token(open), undefined, await answers(p, true)), { ok: true });
  const claimed = await db.waitlistEntry.findUnique({ where: { id: open.id } });
  const booking = await row(claimed.claimedBookingId);
  assert.deepEqual([booking.termsVersion, booking.recordingChoice], [2, "given"]);
  assert.deepEqual((await records({ bookingId: booking.id })).map((r) => r.source), ["waitlist_claim", "waitlist_claim"]);
});

test("a team member's ticks for someone else are ignored, and the participant is asked", async () => {
  const from = runtime.emailSends.length;
  signIn(owner);
  const { booking } = await book(teams, "booked-for", await answers(teams, true));
  assert.deepEqual([booking.termsPending, booking.termsVersion, booking.recordingChoice], [true, null, null]);
  assert.equal((await records({ participantEmail: mail("booked-for") })).length, 0);
  assert.equal((await status(booking.id)).terms, "pending");
  const [ask] = emailsTo(mail("booked-for"), from);
  assert.match(ask.html, new RegExp(`One more step:</strong> please <a href="https://app.example.test/manage/${booking.id}"[^>]*>open your booking</a> to agree to the Participant Terms and tell us if this session can be recorded`));
  assert.match(emailsTo(host.email, from)[0].html, /Terms not agreed yet/);
  assert.doesNotMatch(ask.html, /Do not record/);

  // Booking for themselves, they answer like anyone else, whatever the capitals.
  const own = { participantEmail: owner.email.toUpperCase() };
  assert.deepEqual((await book(teams, "", {}, own)).result, { ok: false, reason: "terms_required" });
  assert.equal((await book(teams, "", await answers(teams, true), own)).booking.recordingChoice, "given");
  // The same goes for the waitlist.
  assert.deepEqual(await joinWaitlistAction({ projectId: teams.id, name: "Wes", email: mail("wes") }), { ok: true });
  assert.equal((await records({ participantEmail: mail("wes") })).length, 0);

  // Only the participant can answer, from the link they opened with their code.
  const terms = await text(teams, "terms");
  const theirs = signManageToken(booking.id, mail("booked-for"));
  for (const token of ["", "x", signManageAdminToken(booking.id, owner.email), signManageToken(booking.id, "someone@else.test"), signManageToken("other", mail("booked-for"))]) {
    assert.deepEqual(await agreeToTermsAction(booking.id, terms.id, token), { ok: false, reason: "expired" });
    assert.deepEqual(await setRecordingPermissionAction(booking.id, true, undefined, token), { ok: false, reason: "expired" });
  }
  signIn(null);
  assert.deepEqual(await agreeToTermsAction(booking.id, "old", theirs), { ok: false, reason: "wording_changed" });
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => agreeToTermsAction(booking.id, terms.id, theirs))).then((r) => r.filter((x) => x.ok).length > 0), true);
  assert.equal((await status(booking.id)).terms, "agreed");
  assert.deepEqual((await records({ bookingId: booking.id })).map((r) => [r.purpose, r.choice, r.source]), [["terms", "given", "booking_page"]], "recorded once");
  // The next time the team books for them, they aren't asked again.
  signIn(owner);
  const next = await book(teams, "booked-for", undefined);
  assert.deepEqual([next.booking.termsPending, next.booking.termsVersion], [false, terms.version]);
});

test("one reminder to agree, at the right time, never twice even after a move", async () => {
  signIn(owner);
  const { booking } = await book(teams, "remind", undefined);
  const sent = (from = 0) => emailsTo(mail("remind"), from).filter((e) => /^Before your session/.test(e.subject));
  const age = (hours, id = booking.id) => db.booking.update({ where: { id }, data: { createdAt: new Date(Date.now() - hours * 3600000) } });
  await sendTermsReminders(); await age(5); await sendTermsReminders();
  assert.equal(sent().length, 0, "not yet: they were asked today");
  await age(25);
  await Promise.all([sendTermsReminders(), sendTermsReminders()]);
  assert.equal(sent().length, 1);
  assert.match(sent()[0].html, new RegExp(`/manage/${booking.id}"`));
  const when = nextSlot();
  const moved = await rescheduleBookingTime(booking.id, when.dateKey, when.time);
  assert.equal(moved.ok, true);
  const now = await row(moved.newBooking.id);
  assert.equal(now.termsPending, true, "still has to agree");
  await age(30, now.id); await sendTermsReminders();
  assert.equal(sent().length, 1);

  const agreed = await book(teams, "agreed", undefined);
  await age(30, agreed.booking.id);
  await agreeToTermsAction(agreed.booking.id, (await text(teams, "terms")).id, signManageToken(agreed.booking.id, mail("agreed")));
  await sendTermsReminders();
  assert.equal(emailsTo(mail("agreed")).filter((e) => /^Before your session/.test(e.subject)).length, 0);
});

test("Zoom records by itself only after a yes; withdrawing switches it off and tells the coach once", async () => {
  const no = await book(zoomed, "zno", await answers(zoomed, false));
  assert.equal(zoom.meetings.get(no.booking.zoomMeetingId), "none");
  const { booking } = await book(zoomed, "zyes", await answers(zoomed, true));
  assert.deepEqual([zoom.meetings.get(booking.zoomMeetingId), booking.zoomAutoRecord], ["cloud", true]);

  const from = runtime.emailSends.length, calls = zoom.calls.length;
  const token = signManageToken(booking.id, mail("zyes"));
  await Promise.all([1, 2, 3].map(() => setRecordingPermissionAction(booking.id, false, undefined, token)));
  assert.equal(zoom.meetings.get(booking.zoomMeetingId), "none");
  assert.deepEqual((await records({ bookingId: booking.id, purpose: "recording" })).map((r) => r.choice), ["given", "withdrawn"]);
  assert.equal((await status(booking.id)).recording, "Permission withdrawn");
  for (const p of [host, owner]) {
    const told = emailsTo(p.email, from);
    assert.equal(told.length, 1);
    assert.match(told[0].subject, /^Do not record: Pat Jones/);
    assert.match(told[0].html, /switched off Zoom's automatic recording/);
    assert.match(told[0].html, /has not been deleted/);
  }
  assert.ok(zoom.calls.slice(calls).every((c) => c.method === "PATCH" && Object.keys(c.body).join() === "settings"), "no recording is touched");

  // Changing their mind again.
  assert.deepEqual(await setRecordingPermissionAction(booking.id, true, "old", token), { ok: false, reason: "wording_changed" });
  assert.deepEqual(await setRecordingPermissionAction(booking.id, true, (await text(zoomed, "recording")).id, token), { ok: true });
  assert.equal(zoom.meetings.get(booking.zoomMeetingId), "cloud");
  // Their answers move with them, and Zoom keeps matching.
  const when = nextSlot();
  const { newBooking } = await rescheduleBookingTime(booking.id, when.dateKey, when.time);
  const moved = await row(newBooking.id);
  assert.deepEqual([moved.recordingChoice, moved.termsVersion, moved.zoomAutoRecord], ["given", 1, true]);
  assert.deepEqual(await setRecordingPermissionAction(booking.id, false, undefined, token), { ok: false, reason: "changed" }, "the old link");
  // Turning recording off for the project switches Zoom off.
  signIn(owner);
  const { id, slug, ...p } = await db.project.findUnique({ where: { id: zoomed.id } });
  const form = { ...p, branding: { logoInitial: "T", primaryColor: "#111111", senderName: "T" }, adminIds: [host.id], ownerId: owner.id };
  assert.equal((await updateProjectAction(slug, { ...form, consent: { termsRequired: true, terms: { title: "", bodyHtml: "" }, recordingPermission: false } })).ok, false);
  assert.equal((await updateProjectAction(slug, { ...form, consent: { ...on, recordingPermission: false } })).ok, true);
  await until(() => zoom.meetings.get(moved.zoomMeetingId) === "none", "Zoom to be switched off");
  assert.equal((await status(moved.id)).canRecord, false);
  await setUp(zoomed);
});

test("if Zoom can't be told, the coach is warned, the owner alerted, and it is tried again", async () => {
  const { booking } = await book(zoomed, "broken", await answers(zoomed, true));
  zoom.broken = true;
  const from = runtime.emailSends.length;
  await setRecordingPermissionAction(booking.id, false, undefined, signManageToken(booking.id, mail("broken")));
  assert.match(emailsTo(host.email, from)[0].html, /couldn't switch off Zoom's automatic recording/);
  assert.ok(emailsTo(owner.email, from).some((e) => /still set to record/.test(e.subject)));
  assert.deepEqual([(await status(booking.id)).canRecord, (await status(booking.id)).zoomStillOn], [false, true]);
  zoom.broken = false;
  await recording.syncAllRecording();
  assert.deepEqual([zoom.meetings.get(booking.zoomMeetingId), (await status(booking.id)).zoomStillOn], ["none", false]);
});

test("a group session records only while every participant has said yes", async () => {
  const p = await makeProject(owner, [host], { sessionCapacity: 5, meetingPlatformPreference: "zoom" });
  await setUp(p);
  const when = nextSlot(), rec = (await text(p, "recording")).id;
  const said = { recordingChoice: "given", zoomAutoRecord: false };
  const [ann, ben] = [await insert(p, "Ann", when, said), await insert(p, "Ben", when, said)];
  const state = () => [ann, ben].map((b) => zoom.meetings.get(b.zoomMeetingId)).join();
  const answer = (b, allow) => setRecordingPermissionAction(b.id, allow, rec, signManageToken(b.id, b.participantEmail));
  await recording.syncRecording(ann.id);
  assert.equal(state(), "cloud,cloud", "everyone said yes");
  await answer(ben, false);
  assert.equal(state(), "none,none", "one withdrew");
  assert.deepEqual([(await status(ann.id)).canRecord, (await status(ann.id)).recording], [false, "Not everyone has said yes"]);
  await answer(ben, true);
  assert.equal(state(), "cloud,cloud");
  const cat = await insert(p, "Cat", when, { zoomAutoRecord: false }); // joins later, not asked
  await recording.syncRecording(cat.id);
  assert.equal(state(), "none,none", "someone joined later without a yes");
  await answer(cat, false);
  assert.equal(state(), "none,none", "and declined");
  await answer(cat, true);
  assert.equal(state(), "cloud,cloud");
});

test("someone can still withdraw after the session, but nothing new can be allowed", async () => {
  const past = { dateKey: day(-3), time: "10:00" };
  for (const state of ["completed", "confirmed"]) {
    const b = await db.booking.create({ data: { projectId: teams.id, adminId: host.id, participantName: "Pia", participantEmail: mail("pia"), ...past, status: state, recordingChoice: "given", meetingPlatform: "teams" } });
    const token = signManageToken(b.id, b.participantEmail), from = runtime.emailSends.length;
    assert.deepEqual(await setRecordingPermissionAction(b.id, false, undefined, token), { ok: true });
    assert.match(emailsTo(host.email, from)[0].html, /already taken place/);
    assert.deepEqual(await setRecordingPermissionAction(b.id, true, (await text(teams, "recording")).id, token), { ok: false, reason: "changed" });
  }
});

test("sessions already set to record are listed and only stopped when asked", async () => {
  const mine = await makeProject(owner, [host]), theirs = await makeProject(boss, [host]);
  const [a, b] = [await insert(mine, "Old1", nextSlot()), await insert(theirs, "Old2", nextSlot())];
  await insert(mine, "Gone", nextSlot(), { status: "cancelled" });
  const past = await insert(mine, "Past", { dateKey: day(-1), time: "00:00" });
  const names = async (id) => (await recording.listSessionsStillRecording(id)).map((x) => x.participantName).filter((n) => /^(Old|Gone|Past)/.test(n));
  assert.deepEqual(await names(owner.id), ["Old1"]);
  assert.deepEqual(await names(), ["Old1", "Old2"]);
  assert.equal((await status(a.id)).zoomStillOn, true, "the coach is warned");
  await recording.syncAllRecording();
  assert.equal(zoom.meetings.get(a.zoomMeetingId), "cloud", "the reminder job leaves them alone");
  signIn(host);
  assert.deepEqual(await stopZoomRecordingsAction(), { ok: false, reason: "unauthorized" });
  signIn(owner);
  assert.deepEqual(await stopZoomRecordingsAction(), { ok: true, stopped: 1, failed: 0 });
  assert.deepEqual([a, b, past].map((x) => zoom.meetings.get(x.zoomMeetingId)), ["none", "cloud", "cloud"]);
  zoom.broken = true; signIn(boss);
  assert.deepEqual(await stopZoomRecordingsAction(), { ok: true, stopped: 0, failed: 1 });
  zoom.broken = false;
  assert.equal((await stopZoomRecordingsAction()).stopped, 1);
  assert.deepEqual(await names(), []);
  assert.equal((await row(a.id)).status, "confirmed");
});

test("privacy notice: only the owner can publish, a draft is never shown, and gaps are refused", async () => {
  const draft = await consent.getPrivacyDraft();
  assert.match(draft.bodyHtml, /DRAFT for approval.*Career Connections Limited.*Recording is optional/);
  assert.equal(draft.contactEmail, "privacy@careerconnectionsltd.com");
  assert.equal(await consent.getPublishedPrivacy(), null);
  for (const who of [null, host, owner]) { signIn(who); assert.deepEqual(await savePrivacyNoticeAction(draft, true), { ok: false, reason: "unauthorized" }); }
  signIn(boss);
  assert.match((await savePrivacyNoticeAction(draft, true)).reason, /still a draft/);
  const ready = { summary: "We use your details to run your session.", bodyHtml: "<p>All of it.</p>", contactEmail: "help@example.test" };
  assert.match((await savePrivacyNoticeAction({ ...ready, contactEmail: "nope" }, false)).reason, /contact email/);
  assert.deepEqual(await savePrivacyNoticeAction(ready, false), { ok: true, version: null });
  assert.equal((await consent.getConsentForm(off.id)).privacy, null, "saving isn't publishing");
  assert.deepEqual(await savePrivacyNoticeAction(ready, true), { ok: true, version: 1 });
  assert.deepEqual(await savePrivacyNoticeAction(ready, true), { ok: true, version: 1 });
  await savePrivacyNoticeAction({ ...ready, bodyHtml: "<p>Work in progress.</p>" }, false);
  const shown = (await consent.getConsentForm(off.id)).privacy;
  assert.deepEqual([shown.summary, shown.bodyHtml, shown.contactEmail], [ready.summary, "<p>All of it.</p>", "help@example.test"]);
  assert.deepEqual(await savePrivacyNoticeAction({ ...ready, bodyHtml: "<p>New.</p>" }, true), { ok: true, version: 2 });
});

test("the note in an email never comes before the message itself", () => {
  assert.equal(addParagraph("<p>When.</p>", "<p>N</p>", "above sign-off"), "<p>When.</p><p>N</p>");
  assert.equal(addParagraph("<div><p>When.</p></div>", "<p>N</p>", "above sign-off"), "<div><p>When.</p><p>N</p></div>");
  assert.equal(addParagraph("<div><p>When.</p><p>Bye</p></div>", "<p>N</p>", "above sign-off"), "<div><p>When.</p><p>N</p><p>Bye</p></div>");
  assert.equal(addParagraph("When.", "<p>N</p>", "above sign-off"), "When.<p>N</p>");
});

test("wording keeps plain formatting only", () => {
  assert.equal(cleanConsentHtml('<p style="color:red">a\nb</p>\n<ul><li>x</li></ul><img src=x onerror=1><iframe src="https://x"></iframe><a href="javascript:alert(1)">y</a>'), '<p>a b</p><ul><li>x</li></ul><a target="_blank" rel="noopener noreferrer">y</a>');
  assert.equal(cleanConsentHtml('<p><a href="https://ok.example" onclick="x">z</a></p><p></p>'), '<p><a href="https://ok.example" target="_blank" rel="noopener noreferrer">z</a></p>');
});
