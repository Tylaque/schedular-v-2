const assert = require("node:assert/strict");
const { test, before, after } = require("node:test");
const { s, db, day, graph, runtime, person, makeProject, until, cleanUp } = require("./fake-graph.cjs");
const { createBooking, cancelBooking, rescheduleBookingTime } = require("../lib/data/bookings.ts");
const { hidesInterviewer } = require("../lib/data/session-types.ts");
const { confirmBookingAction } = require("../lib/actions.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const BookPage = require("../app/book/[project]/page.tsx").default;

const NAME = "Hana Hidden";
let owner, hana, feedback, standard;
before(async () => {
  owner = await person("Olive Owner", { microsoft: true, role: "super_admin", notifyOnBooking: true });
  hana = await person(NAME);
  feedback = await db.sessionType.create({ data: { name: `Feedback ${s}`, classification: "FEEDBACK" } });
  standard = await db.sessionType.create({ data: { name: `Interview ${s}`, classification: "STANDARD" } });
});
after(async () => {
  await cleanUp();
  await db.sessionType.deleteMany({ where: { id: { in: [feedback.id, standard.id] } } });
  await db.$disconnect();
});

/** Templates someone has edited to use the name in the subject, and outside the part that is hidden. */
async function project(extra) {
  const p = await makeProject(owner, [hana], extra);
  for (const [category, audience] of [["booking_confirmation", "participant"], ["booking_confirmation", "admin"], ["booking_confirmation", "super_admin"],
    ["reschedule_notice", "participant"], ["cancellation_notice", "participant"], ["reminder", "participant"]]) {
    await db.emailTemplate.create({ data: { category, audience, projectId: p.id, subject: `${category} with {{admin_name}}`,
      bodyHtml: "<p>You meet {{admin_name}}.</p>{{#unless is_feedback}}<p>Interviewer: {{admin_name}}</p>{{/unless is_feedback}}" } });
  }
  return p;
}

let n = 0;
/** Books, reminds, moves and cancels; returns every email by who it went to. */
async function lifetime(p, extra = {}, afterBooking = async () => {}) {
  const guest = `guest${++n}-${s}@example.test`;
  const from = runtime.emailSends.length;
  const result = await createBooking({ projectId: p.id, dateKey: day(5), time: `${n}:00`, participantName: "Pat", participantEmail: guest, ...extra });
  assert.equal(result.ok, true);
  await afterBooking(result.booking.id);
  const event = [...graph.events.values()].at(-1);
  const soon = new Date(Date.now() + 3600000);
  await db.booking.update({ where: { id: result.booking.id }, data: { dateKey: soon.toISOString().slice(0, 10), time: `${soon.getUTCHours()}:${String(soon.getUTCMinutes()).padStart(2, "0")}` } });
  await sendReminders();
  const moved = await rescheduleBookingTime(result.booking.id, day(6), `${n}:00`, { keepSameAdminIfPossible: true });
  assert.equal(moved.ok, true);
  const again = await rescheduleBookingTime(moved.newBooking.id, day(7), `${n}:00`, { keepSameAdminIfPossible: true });
  assert.equal(again.ok, true);
  await cancelBooking(again.newBooking.id);
  // Two confirmations, a reminder, two moves and a cancellation, and the same but the reminder to the interviewer.
  const mine = (to) => runtime.emailSends.slice(from).filter((m) => m.to === to && !m.subject.includes("Integration"));
  await until(() => mine(guest).length === 6 && mine(hana.email).length === 5 && mine(owner.email).length === 5, "every email");
  return { guest: mine(guest), team: [...mine(hana.email), ...mine(owner.email)], event, id: again.newBooking.id };
}
const text = (m) => `${m.subject} ${m.html} ${m.text}`;
const kinds = (list) => [...new Set(list.map((m) => m.subject.split(" ")[0]))].sort();
const ALL = ["booking_confirmation", "cancellation_notice", "reminder", "reschedule_notice"];

function assertHidden({ guest, team, event }) {
  assert.deepEqual(kinds(guest), ALL);
  for (const m of guest) {
    assert.doesNotMatch(text(m), /Hana|Hidden|Interviewer:/, m.subject);
    assert.match(m.html, /You meet your interviewer\./);
  }
  for (const m of team) assert.match(m.html, /Interviewer: Hana Hidden/, m.subject);
  assert.equal(event.hideAttendees, true);
}

test("Feedback as the project's default hides the name in every participant email", async () => {
  const p = await project({ defaultSessionTypeId: feedback.id });
  const result = await lifetime(p);
  assertHidden(result);
  const booking = await db.booking.findUnique({ where: { id: result.id } });
  assert.equal(booking.sessionTypeId, feedback.id, "kept after moving twice");
  assert.equal(booking.sessionTypeName, feedback.name);
});

test("Feedback chosen for one booking hides the name, whatever the project's default", async () => {
  assertHidden(await lifetime(await project({ defaultSessionTypeId: standard.id }), { sessionTypeId: feedback.id }));
});

test("bookings made before this change are recognised by the saved name of their type", async () => {
  const p = await project({ defaultSessionTypeId: feedback.id });
  assertHidden(await lifetime(p, {}, (id) => db.booking.update({ where: { id }, data: { sessionTypeId: null } })));
  // The project's default changes later; the old booking doesn't.
  const old = await db.booking.create({ data: { projectId: p.id, adminId: hana.id, participantName: "Pat", participantEmail: "old@example.test", dateKey: day(8), time: "1:00", status: "rescheduled", sessionTypeName: feedback.name } });
  const moved = await db.booking.create({ data: { projectId: p.id, adminId: hana.id, participantName: "Pat", participantEmail: "old@example.test", dateKey: day(8), time: "2:00", rescheduledFromId: old.id } });
  await db.project.update({ where: { id: p.id }, data: { defaultSessionTypeId: standard.id } });
  assert.equal(await hidesInterviewer(old.id), true);
  assert.equal(await hidesInterviewer(moved.id), true, "one that lost its type when it was moved");
});

test("other session types still show the interviewer", async () => {
  for (const extra of [{ defaultSessionTypeId: standard.id }, {}]) {
    const { guest, event } = await lifetime(await project(extra));
    for (const m of guest) assert.match(m.html, /You meet Hana Hidden\.[\s\S]*Interviewer: Hana Hidden/, m.subject);
    assert.equal(event.hideAttendees, false);
  }
});

test("the booking page and its answer never name the interviewer for Feedback", async () => {
  const p = await project({ defaultSessionTypeId: feedback.id, assignmentMode: "PARTICIPANT_CHOICE" });
  const open = async (slug) => (await BookPage({ params: Promise.resolve({ project: slug }) })).props;
  const page = await open(p.slug);
  assert.doesNotMatch(JSON.stringify(page), /Hana|Olive|HA"/);
  assert.equal(page.slotAdminMap, undefined);
  assert.equal(page.project.choosesInterviewer, false, "nobody can choose someone they mustn't see");
  runtime.headerValues = { "x-forwarded-for": "203.0.113.9" };
  // Even a hand-made request with an interviewer in it gets one assigned instead.
  const answer = await confirmBookingAction({ projectId: p.id, dateKey: day(5), time: "20:00", participantName: "Pat", participantEmail: `page-${s}@example.test`, adminId: "someone" });
  assert.equal(answer.ok, true);
  assert.equal(answer.adminName, null);
  assert.match(answer.teamsJoinUrl, /^https:\/\/teams\.example\/events-/);
  assert.doesNotMatch(JSON.stringify(answer), /Hana/);

  // Without Feedback, choosing works as before, but the owner isn't in the page.
  const q = await project({ assignmentMode: "PARTICIPANT_CHOICE" });
  const other = await open(q.slug);
  assert.equal(other.project.choosesInterviewer, true);
  assert.match(JSON.stringify(other.slotAdminMap), /Hana Hidden/);
  assert.doesNotMatch(JSON.stringify(other), /Olive/);
});
