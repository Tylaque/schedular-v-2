const assert = require("node:assert/strict");
const { test, before, after } = require("node:test");
process.env.AZURE_AD_TENANT_ID ??= "9f6e83db-7a61-4c31-a5d8-1df830f649bf";
const { s, db, day, graph, runtime, person, makeProject, quiet, cleanUp, projectIds } = require("./fake-graph.cjs");
const D = require("../lib/session-type-defaults.ts");
const actions = require("../lib/actions.ts");
const { createBooking } = require("../lib/data/bookings.ts");
const { ensureSeedSessionTypes, hidesInterviewer, listSessionTypes } = require("../lib/data/session-types.ts");

let orgOwner, superAdmin, helper, cert;
const typeIds = [];
const signIn = (admin) => { runtime.session = admin && { user: { id: admin.id, role: admin.role }, expires: new Date(Date.now() + 600_000).toISOString() }; };
const makeType = async (name, classification = "STANDARD") => {
  const type = await db.sessionType.create({ data: { name: `${name} ${s}`, classification } });
  typeIds.push(type.id);
  return type;
};
before(async () => {
  orgOwner = await person("Olga Org", { role: "org_owner" });
  superAdmin = await person("Sam Super", { microsoft: true, role: "super_admin" });
  helper = await person("Hal Helper");
  cert = await db.certification.create({ data: { name: `Level 2 ${s}` } });
});
after(async () => {
  await cleanUp();
  await db.auditLog.deleteMany({ where: { entityId: { in: [...typeIds, "seed_session_interview", "seed_session_feedback"] } } });
  await db.sessionType.deleteMany({ where: { id: { in: typeIds } } });
  await db.certification.deleteMany({ where: { id: cert.id } });
  await db.$disconnect();
});

const FORM = {
  durationMinutes: 60, dailyStart: "09:00", dailyEnd: "17:00", includeWeekends: false, bufferMinutes: 15, minNoticeHours: 2, sessionCapacity: 1,
  assignmentMode: "AUTO", certificationIds: [], meetingPlatformPreference: "auto", termsRequired: false, recordingPermission: false,
  reminderSchedules: [{ hoursBefore: 24, label: "24 Hour Reminder" }, { hoursBefore: 1, label: "1 Hour Reminder" }],
};
const FULL = {
  durationMinutes: 45, dailyStart: "10:00", dailyEnd: "16:30", includeWeekends: true, bufferMinutes: 5, minNoticeHours: 24, sessionCapacity: 3,
  assignmentMode: "PARTICIPANT_CHOICE", certificationIds: ["c1"], meetingPlatform: "teams", reminderHours: [72, 3], termsRequired: true, recordingPermission: true,
};
const defaults = (part) => ({ ...D.NO_DEFAULTS, ...part });
const names = () => "Level 2";
const fill = (input) => D.fillNewProject({ current: FORM, filled: FORM, standard: FORM, byHand: [], name: names, ...input });
const keys = (list) => list.map((x) => x.key);

test("a new project: a type with nothing set leaves the form exactly as it is", () => {
  for (const d of [null, undefined, D.NO_DEFAULTS]) {
    const r = fill({ defaults: d });
    assert.deepEqual(r, { next: FORM, byHand: [], filledIn: [], kept: [] });
  }
  assert.equal(D.summariseDefaults(D.NO_DEFAULTS), "None set");
});

test("a new project: every default is filled in and named in plain words", () => {
  const r = fill({ defaults: FULL });
  assert.deepEqual(Object.fromEntries(r.filledIn.map((x) => [x.label, x.value])), {
    "Session duration": "45 minutes", "Daily hours": "10:00 AM to 4:30 PM", Weekends: "included", Buffer: "5 minutes", "Minimum notice": "24 hours",
    "Session capacity": "3 people", "How interviewers are chosen": "Participant choice", "Required certifications": "Level 2",
    "Meeting platform": "Teams only", Reminders: "3 days and 3 hours before", "Agreeing to terms": "on", "Permission to record": "on",
  });
  assert.deepEqual(r.next.reminderSchedules, [{ hoursBefore: 72, label: "3 Day Reminder" }, { hoursBefore: 3, label: "3 Hour Reminder" }]);
  assert.equal(r.next.durationMinutes, 45);
  assert.equal(D.summariseDefaults(FULL), "45 min · 10:00 AM to 4:30 PM · Weekends · 9 more");
});

test("a new project: what someone changed by hand is kept, also when they switch type", () => {
  const mine = { ...FORM, durationMinutes: 50 };
  const first = fill({ current: mine, defaults: defaults({ durationMinutes: 45, bufferMinutes: 0, meetingPlatform: "zoom" }) });
  assert.equal(first.next.durationMinutes, 50);
  assert.deepEqual(keys(first.filledIn), ["buffer", "platform"]);
  assert.deepEqual(first.kept, [{ key: "duration", label: "Session duration", value: "50 minutes" }]);
  // The first type's values go back to the usual ones before the second type's go in.
  const second = fill({ current: first.next, filled: first.next, byHand: first.byHand, defaults: defaults({ minNoticeHours: 12 }) });
  assert.deepEqual(second.next, { ...FORM, durationMinutes: 50, minNoticeHours: 12 });
  const none = fill({ current: second.next, filled: second.next, byHand: second.byHand, defaults: null });
  assert.deepEqual(none.next, mine);
  // Changing a filled-in value counts as well, and so does renaming a reminder.
  const edited = { ...second.next, minNoticeHours: 6, reminderSchedules: [{ hoursBefore: 24, label: "Tomorrow!" }, FORM.reminderSchedules[1]] };
  const third = fill({ current: edited, filled: second.next, byHand: second.byHand, defaults: FULL });
  assert.deepEqual([third.next.minNoticeHours, third.next.reminderSchedules[0].label], [6, "Tomorrow!"]);
});

test("an existing project: lists what would change, and nothing when it all matches", () => {
  const r = D.compareWithType(FORM, defaults({ durationMinutes: 45, bufferMinutes: 15, reminderHours: [1, 24], certificationIds: ["c1"] }), names);
  assert.deepEqual(r.changes, [
    { key: "duration", label: "Session duration", from: "60 minutes", to: "45 minutes" },
    { key: "certifications", label: "Required certifications", from: "none", to: "Level 2" },
  ]);
  assert.deepEqual(r.next, { ...FORM, durationMinutes: 45, certificationIds: ["c1"] });
  assert.deepEqual(D.compareWithType(FORM, defaults({ bufferMinutes: 15 }), names), { next: FORM, changes: [] });
  const unlisted = { ...FORM, reminderSchedules: [] };
  assert.deepEqual(D.compareWithType(unlisted, defaults({ reminderHours: [24, 1] }), names), { next: unlisted, changes: [] }, "the usual two are sent anyway");
  assert.equal(D.compareWithType(unlisted, defaults({ reminderHours: [72] }), names).changes[0].from, "24 hours and 1 hour before");
  // A type can't switch consent off.
  const on = { ...FORM, termsRequired: true, recordingPermission: true };
  assert.deepEqual(D.compareWithType(on, D.NO_DEFAULTS, names).changes, []);
});

test("the same limits as the project form, whatever is sent", () => {
  assert.deepEqual(D.checkDefaults({ ...FULL, extra: 1 }, "STANDARD"), { ok: true, value: FULL });
  assert.deepEqual(D.checkDefaults(null, "STANDARD"), { ok: true, value: D.NO_DEFAULTS });
  const bad = (part, type = "STANDARD") => Object.keys(D.checkDefaults(defaults(part), type).errors ?? {});
  for (const n of [4, 481, 45.5, NaN, "45", {}]) assert.deepEqual(bad({ durationMinutes: n }), ["duration"], String(n));
  assert.deepEqual(bad({ bufferMinutes: -1, minNoticeHours: -1, sessionCapacity: 0 }), ["buffer", "notice", "capacity"]);
  for (const [dailyStart, dailyEnd] of [["09:00", null], [null, "17:00"], ["17:00", "09:00"], ["09:00", "09:00"], ["9am", "5pm"], ["09:00", "25:00"]]) {
    assert.deepEqual(bad({ dailyStart, dailyEnd }), ["hours"], `${dailyStart}-${dailyEnd}`);
  }
  assert.deepEqual(bad({ reminderHours: [0] }), ["reminders"]);
  assert.deepEqual(bad({ meetingPlatform: "skype", assignmentMode: "X" }), ["assignment", "platform"]);
  assert.deepEqual(bad({ assignmentMode: "PARTICIPANT_CHOICE" }, "FEEDBACK"), ["assignment"]);
  assert.deepEqual(bad({ assignmentMode: "AUTO" }, "FEEDBACK"), []);
});

test("only the organisation owner can save defaults; super admins can use them; existing projects never change", async () => {
  const type = await makeType("Interview");
  const project = await makeProject(superAdmin, [helper], { defaultSessionTypeId: type.id });
  const snapshot = () => db.project.findUnique({ where: { id: project.id }, include: { reminderSchedules: true, certificationRequirements: true, consentTexts: true } });
  const untouched = await snapshot();
  const full = { ...FULL, certificationIds: [cert.id, "long-gone"] };
  for (const who of [null, helper, superAdmin]) {
    signIn(who);
    assert.deepEqual(await actions.saveSessionTypeDefaultsAction(type.id, full), { ok: false, reason: "unauthorized" });
  }
  assert.equal(await db.sessionTypeDefaults.count({ where: { sessionTypeId: type.id } }), 0);

  signIn(orgOwner);
  const wrong = await actions.saveSessionTypeDefaultsAction(type.id, { ...full, durationMinutes: 9999 });
  assert.equal(wrong.ok, false);
  assert.match(wrong.errors.duration, /5 to 480/);
  assert.equal(await db.sessionTypeDefaults.count({ where: { sessionTypeId: type.id } }), 0, "nothing half saved");

  const saved = await actions.saveSessionTypeDefaultsAction(type.id, full);
  assert.deepEqual(saved, { ok: true, defaults: { ...FULL, certificationIds: [cert.id] } });
  assert.deepEqual((await listSessionTypes()).find((t) => t.id === type.id).defaults, saved.defaults);
  await actions.updateSessionTypeAction(type.id, `Renamed ${s}`, "New words", "STANDARD");
  assert.deepEqual((await listSessionTypes()).find((t) => t.id === type.id).defaults, saved.defaults, "kept when the type is renamed");
  const [log] = await db.auditLog.findMany({ where: { entityId: type.id, afterState: { path: ["defaults", "durationMinutes"], equals: 45 } } });
  assert.equal(log.actorLabel, "Olga Org");

  assert.deepEqual(await actions.saveSessionTypeDefaultsAction(type.id, D.NO_DEFAULTS), { ok: true, defaults: null });
  assert.equal(await db.sessionTypeDefaults.count({ where: { sessionTypeId: type.id } }), 0);
  assert.deepEqual(await snapshot(), untouched, "the project using the type is exactly as it was");
  assert.equal((await actions.saveSessionTypeDefaultsAction("nope", full)).reason, "not_found");
});

test("Standard and Feedback: asks first, says what it reaches, and then sticks", async () => {
  const type = await makeType("Review", "FEEDBACK");
  const project = await makeProject(superAdmin, [helper], { defaultSessionTypeId: type.id });
  const booked = await createBooking({ projectId: project.id, dateKey: day(5), time: "9:00", participantName: "Pat", participantEmail: `p-${s}@example.test` });
  await makeProject(superAdmin, [helper], { defaultSessionTypeId: type.id, deletedAt: new Date() });
  assert.equal(await hidesInterviewer(booked.booking.id), true);

  signIn(orgOwner);
  assert.deepEqual(await actions.updateSessionTypeAction(type.id, type.name, "", "STANDARD"), { ok: false, reason: "confirm_privacy", use: { projects: 1, sessions: 1 } });
  assert.equal(await hidesInterviewer(booked.booking.id), true, "still private until confirmed");
  assert.equal((await actions.updateSessionTypeAction(type.id, type.name, "just words", "FEEDBACK")).ok, true, "other edits don't ask");
  signIn(superAdmin);
  assert.equal((await actions.updateSessionTypeAction(type.id, type.name, "", "STANDARD", true)).ok, false);
  signIn(orgOwner);
  assert.equal((await actions.updateSessionTypeAction(type.id, type.name, "", "STANDARD", true)).ok, true);
  assert.equal(await hidesInterviewer(booked.booking.id), false);

  // Participant choice doesn't apply once the type is Feedback, and can't be saved for it.
  await actions.saveSessionTypeDefaultsAction(type.id, defaults({ durationMinutes: 45, assignmentMode: "PARTICIPANT_CHOICE" }));
  const back = await actions.updateSessionTypeAction(type.id, type.name, "", "FEEDBACK", true);
  assert.deepEqual([back.defaults.durationMinutes, back.defaults.assignmentMode], [45, null]);
  assert.match((await actions.saveSessionTypeDefaultsAction(type.id, defaults({ assignmentMode: "PARTICIPANT_CHOICE" }))).errors.assignment, /can't choose/);
  assert.equal(await hidesInterviewer(booked.booking.id), true);
  const taken = await makeType("Taken");
  assert.deepEqual(await actions.updateSessionTypeAction(type.id, taken.name, "", "FEEDBACK"), { ok: false, reason: "A session type with that name already exists." });
});

test("the built-in types keep a confirmed choice, and an old Feedback type is still put right", async () => {
  await ensureSeedSessionTypes();
  const is = async (id) => (await db.sessionType.findUnique({ where: { id } })).classification;
  signIn(orgOwner);
  await actions.updateSessionTypeAction("seed_session_interview", "Interview", "", "FEEDBACK", true);
  await ensureSeedSessionTypes();
  assert.equal(await is("seed_session_interview"), "FEEDBACK", "opening the page again doesn't undo it");
  await actions.updateSessionTypeAction("seed_session_interview", "Interview", "", "STANDARD", true);
  await db.sessionType.update({ where: { id: "seed_session_feedback" }, data: { classification: "STANDARD" } });
  await ensureSeedSessionTypes();
  assert.equal(await is("seed_session_feedback"), "FEEDBACK", "nobody chose Standard, so it is private again");
});

test("changing duration, hours and the rest never moves, cancels or re-sends anything already booked", async () => {
  const second = await person("Ina Second");
  const project = await makeProject(superAdmin, [helper, second], { durationMinutes: 60, sessionCapacity: 2 });
  const book = async (dateKey, time, n) => {
    const r = await createBooking({ projectId: project.id, dateKey, time, participantName: `Pat ${n}`, participantEmail: `move${n}-${s}@example.test` });
    assert.equal(r.ok, true);
    return r.booking.id;
  };
  // Early, late and group sessions, which the new hours and capacity would not allow.
  await book(day(5), "6:00", 1);
  await book(day(5), "22:00", 2);
  await book(day(6), "12:00", 3);
  await book(day(6), "12:00", 4);
  await quiet();
  await db.booking.create({ data: { projectId: project.id, adminId: helper.id, participantName: "Zoe", participantEmail: `zoom-${s}@example.test`, dateKey: day(7), time: "7:00", meetingPlatform: "zoom", zoomMeetingId: "123", zoomJoinUrl: "https://zoom.example/123" } });
  await db.waitlistEntry.create({ data: { projectId: project.id, name: "Wai", email: `wait-${s}@example.test`, dateKey: day(6), time: "12:00" } });
  const state = async () => ({
    bookings: await db.booking.findMany({ where: { projectId: project.id }, orderBy: { id: "asc" } }),
    waitlist: await db.waitlistEntry.findMany({ where: { projectId: project.id } }),
    emails: runtime.emailSends.length, calendar: graph.calls.length, invites: JSON.stringify([...graph.events.values()]),
  });
  const was = await state();
  assert.equal(was.bookings.length, 5);

  signIn(superAdmin);
  const change = (extra) => actions.updateProjectAction(project.slug, {
    name: project.name, company: project.company, description: "", durationMinutes: 45, dailyStart: "10:00", dailyEnd: "16:00", includeWeekends: false,
    minNoticeHours: 240, timezone: "UTC", bookingDeadlineDays: 0, bufferMinutes: 30, maxSessionsPerAdminPerDay: 1, sessionCapacity: 1,
    availabilityLockDate: project.availabilityLockDate, branding: { logoInitial: "T", primaryColor: "#111111", senderName: "Tests" }, status: "active",
    availabilityPeriodDays: 30, adminIds: [helper.id, second.id], ownerId: superAdmin.id, meetingPlatformPreference: "zoom", assignmentMode: "PARTICIPANT_CHOICE",
    reminderSchedules: [{ hoursBefore: 72, label: "3 Day Reminder" }], consent: { termsRequired: false, recordingPermission: false }, ...extra,
  });
  for (const extra of [{}, { durationMinutes: 120, dailyStart: "08:00", dailyEnd: "09:00" }]) {
    assert.deepEqual(await change(extra), { ok: true, reassigned: 0, flagged: 0, flaggedBookings: [] });
    assert.equal((await actions.setProjectCertificationRequirementsAction(project.id, [cert.id])).ok, true);
    await quiet();
    assert.deepEqual(await state(), was);
  }
});

test("a failed save says why and makes nothing; a certification deleted meanwhile doesn't block it", async () => {
  const input = (extra) => ({
    name: `Copy ${s}`, company: "Tests", description: "", ...FORM, timezone: "UTC", bookingDeadlineDays: 0, maxSessionsPerAdminPerDay: 5,
    availabilityLockDate: new Date(Date.now() + 9e8), branding: { logoInitial: "T", primaryColor: "#111111", senderName: "Tests" }, availabilityPeriodDays: 30, adminIds: [], ...extra,
  });
  const made = () => db.project.findMany({ where: { name: `Copy ${s}` }, include: { certificationRequirements: true } });
  signIn(helper);
  assert.deepEqual(await actions.createProjectAction(input()), { ok: false, reason: "unauthorized" });
  signIn(superAdmin);
  assert.deepEqual(await actions.createProjectAction(input({ durationMinutes: 1 })), { ok: false, reason: "Duration must be 5–480 minutes." });
  assert.equal((await made()).length, 0);
  await assert.rejects(actions.createProjectAction(input({ certificationIds: [cert.id, "long-gone"] })), /NEXT_REDIRECT/);
  const [project] = await made();
  projectIds.push(project.id);
  assert.deepEqual(project.certificationRequirements.map((c) => c.certificationId), [cert.id]);
});
