const assert = require("node:assert/strict");
const { test, before, beforeEach, after } = require("node:test");
const { db, runtime, projectIds, cleanUp } = require("./fake-graph.cjs");
const { DEMO_PROJECT_ID, DEMO_STAFF_EMAILS, DEMO_STAFF_IDS, ensureDemoBaseline, resetDemoProject } = require("../lib/demo.ts");
const { createBooking, cancelBooking, rescheduleBookingTime } = require("../lib/data/bookings.ts");
const { getConsolidatedAvailability } = require("../lib/data/availability.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const { requestManagePin } = require("../app/manage/[bookingId]/actions.ts");

const BAD_NAME = "Win a prize at www.evil.example";
const NOTE = /demo booking, so there is no real meeting or calendar invite\. Didn't book this\? You can ignore this email\./;
let slots;
before(async () => {
  await ensureDemoBaseline(db);
  projectIds.push(DEMO_PROJECT_ID);
  await db.booking.deleteMany({ where: { projectId: DEMO_PROJECT_ID } });
  const body = (extra = "") => `<div><p>Hi {{participant_name}},</p><p>For {{participant_name}}.${extra}</p><p>Thanks</p></div>`;
  const link = '{{#unless has_meeting_link}}LINK PENDING{{/unless has_meeting_link}}{{#unless no_meeting_link}}JOIN{{/unless no_meeting_link}}</p><p>The meeting link will also appear on your calendar invitation shortly.';
  for (const [category, audience, bodyHtml] of [["booking_confirmation", "participant", body(link)], ["booking_confirmation", "admin", body(link)],
    ["reschedule_notice", "participant", body()], ["cancellation_notice", "participant", body()], ["reminder", "participant", body()], ["verification_pin", "participant", body(" Code {{pin}}")]]) {
    await db.emailTemplate.create({ data: { category, audience, projectId: DEMO_PROJECT_ID, subject: `${category}: {{participant_name}}`, bodyHtml } });
  }
  const availability = await getConsolidatedAvailability(DEMO_PROJECT_ID);
  slots = Object.entries(availability).flatMap(([dateKey, times]) => times.map((time) => ({ dateKey, time })));
  assert.ok(slots.length > 12);
});
beforeEach(async () => {
  await db.booking.deleteMany({ where: { projectId: DEMO_PROJECT_ID } });
  await db.auditLog.deleteMany({ where: { projectId: DEMO_PROJECT_ID } });
  runtime.emailSends.length = 0;
});
after(async () => {
  await cleanUp();
  await db.admin.deleteMany({ where: { id: { in: DEMO_STAFF_IDS } } });
  await db.$disconnect();
});
const book = (i, email, name = BAD_NAME) => createBooking({ projectId: DEMO_PROJECT_ID, ...slots[i], participantName: name, participantEmail: email });
const sentTo = (email) => runtime.emailSends.filter((m) => m.to === email);
async function settle(count) {
  for (let i = 0; i < 100 && runtime.emailSends.length < count; i++) await new Promise((r) => setTimeout(r, 25));
}

test("a visitor gets every demo email themselves, once, with nothing typed in the name box", async () => {
  const visitor = "visitor@example.test";
  const result = await book(0, visitor);
  assert.equal(result.ok, true);
  assert.equal(sentTo(visitor).length, 1, "one confirmation, not two");
  runtime.headerValues = { "x-forwarded-for": "203.0.113.7" };
  assert.deepEqual(await requestManagePin(result.booking.id, visitor), { sent: true });
  const moved = await rescheduleBookingTime(result.booking.id, slots[9].dateKey, slots[9].time, { keepSameAdminIfPossible: true });
  await settle(5);
  await cancelBooking(moved.newBooking.id);
  await settle(7);
  const emails = sentTo(visitor);
  assert.deepEqual(emails.map((m) => m.subject), ["booking_confirmation: you", "verification_pin: you", "reschedule_notice: you", "cancellation_notice: you"]);
  for (const m of emails) {
    assert.doesNotMatch(`${m.subject} ${m.html} ${m.text ?? ""}`, /evil|prize|LINK PENDING|JOIN|calendar invitation/);
    assert.match(m.html, /<p>Hi there,<\/p><p>For you\./);
    assert.match(m.html, NOTE);
  }
  // Everything else goes to the demo's own staff addresses.
  for (const m of runtime.emailSends) assert.ok(m.to === visitor || DEMO_STAFF_EMAILS.includes(m.to), m.to);
});

test("the demo sends no reminders", async () => {
  const soon = new Date(Date.now() + 3600000 + 3 * 3600000); // Nairobi is UTC+3
  await db.booking.create({ data: { projectId: DEMO_PROJECT_ID, adminId: DEMO_STAFF_IDS[0], participantName: "x", participantEmail: "visitor@example.test",
    dateKey: soon.toISOString().slice(0, 10), time: `${soon.getUTCHours()}:${String(soon.getUTCMinutes()).padStart(2, "0")}` } });
  await sendReminders();
  assert.equal(runtime.emailSends.length, 0);
});

test("two bookings a day for each inbox, even after the demo is reset", async () => {
  assert.equal((await book(0, "jane@example.test")).ok, true);
  assert.equal((await book(1, "Jane+news@example.test")).ok, true);
  const refused = { ok: false, reason: "demo_limit_reached" };
  assert.deepEqual(await book(2, "jane+3@example.test"), refused);
  assert.equal((await book(2, "someone-else@example.test")).ok, true);
  await resetDemoProject(db);
  await db.booking.deleteMany({ where: { projectId: DEMO_PROJECT_ID } });
  const sent = runtime.emailSends.length;
  assert.deepEqual(await book(3, "jane@example.test"), refused);
  assert.equal(runtime.emailSends.length, sent, "a refused booking emails nobody");
  // A day later the count starts again, and a reset clears the old entries.
  await db.auditLog.updateMany({ where: { projectId: DEMO_PROJECT_ID }, data: { createdAt: new Date(Date.now() - 25 * 3600000) } });
  assert.equal((await book(3, "jane@example.test")).ok, true);
  await resetDemoProject(db);
  assert.equal(await db.auditLog.count({ where: { projectId: DEMO_PROJECT_ID } }), 1);
});

test("50 bookings a day in total, and bookings made together can't slip past", async () => {
  await db.auditLog.createMany({ data: Array.from({ length: 48 }, (_, i) => ({
    action: "booking_created", actorType: "participant", actorLabel: "x", entityType: "Booking", entityId: `x${i}`, projectId: DEMO_PROJECT_ID,
    afterState: { participantEmail: `x${i}@example.test` },
  })) });
  const results = await Promise.all([0, 2, 4, 6].map((i) => book(i, `y${i}@example.test`)));
  assert.equal(results.filter((r) => r.ok).length, 2);
  assert.equal(results.filter((r) => r.reason === "demo_limit_reached").length, 2);
});
