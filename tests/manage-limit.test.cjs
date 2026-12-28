// Moving and cancelling from the manage page: the network limit, who skips it, and places never being taken twice.
const assert = require("node:assert/strict");
const { test, before, beforeEach, after } = require("node:test");
const { s, db, day, runtime, person, makeProject, quiet, cleanUp } = require("./fake-graph.cjs");
const { participantCancelAction, participantRescheduleAction } = require("../app/manage/[bookingId]/actions.ts");
const { confirmBookingAction, joinWaitlistAction } = require("../lib/actions.ts");
const { createBooking, rescheduleBookingTime } = require("../lib/data/bookings.ts");
const { signManageToken, signManageAdminToken } = require("../lib/manage-token.ts");
const { __resetRateLimitsForTests } = require("../lib/rate-limit.ts");

let owner, host, stranger, gone, project;
const time = (n) => `${String(Math.floor(n / 2)).padStart(2, "0")}:${n % 2 ? "30" : "00"}`;
let next = 0;
/** A booking of its own on day 5, with the link its participant would have. */
async function book(extra = {}) {
  const n = next++;
  const email = `manage${n}-${s}@example.test`;
  const result = await createBooking({ projectId: project.id, dateKey: day(5), time: time(n), participantName: "Pat", participantEmail: email, ...extra });
  assert.equal(result.ok, true, JSON.stringify(result));
  return { id: result.booking.id, email, token: signManageToken(result.booking.id, email) };
}
const status = async (id) => (await db.booking.findUnique({ where: { id } })).status;
const network = (ip) => { runtime.headerValues = { "x-forwarded-for": ip }; };
const LIMITED_CANCEL = { cancelled: false, reason: "rate_limited" };
const LIMITED_MOVE = { ok: false, reason: "rate_limited" };
/** A move that is always refused, so it can be repeated. */
const badMove = (b) => participantRescheduleAction(b.id, day(20), "10:00", b.token);

before(async () => {
  owner = await person("Olive Owner", { role: "super_admin" });
  host = await person("Hal Host");
  stranger = await person("Sam Stranger");
  gone = await person("Gone Admin", { isActive: false });
  project = await makeProject(owner, [host], { selfServiceWindowHours: 1 });
});
beforeEach(() => { __resetRateLimitsForTests(); runtime.session = null; network("203.0.113.1"); });
after(async () => { await quiet(); await cleanUp(); await db.$disconnect(); });

test("one network gets 50 moves and 50 cancellations, counted separately; the next is refused and changes nothing", async () => {
  const done = await book(), mine = await book();
  assert.deepEqual(await participantCancelAction(done.id, done.token), { cancelled: true });
  for (let i = 1; i < 50; i++) assert.deepEqual(await participantCancelAction(done.id, done.token), { cancelled: false }, `cancellation ${i + 1}`);
  assert.deepEqual(await participantCancelAction(mine.id, mine.token), LIMITED_CANCEL);
  for (let i = 0; i < 50; i++) assert.equal((await badMove(mine)).reason, "no_admin_available", `move ${i + 1}`);
  assert.deepEqual(await participantRescheduleAction(mine.id, day(6), "10:00", mine.token), LIMITED_MOVE);
  assert.equal(await status(mine.id), "confirmed");
  network("203.0.113.2");
  assert.deepEqual(await participantCancelAction(mine.id, mine.token), { cancelled: true }, "another network is fine");
});

test("nobody signed out gets the admin exemption, whatever they send", async () => {
  const mine = await book();
  const adminLink = signManageAdminToken(mine.id, owner.email); // a real link from the owner's email
  for (let i = 0; i < 50; i++) { await participantCancelAction(mine.id, "nonsense").catch(() => {}); await badMove(mine); }
  const pretenders = [
    ["no session", null], ["an empty session", {}], ["a session without a person", { user: {} }], ["a blank id", { user: { id: "" } }],
    ["an unknown id", { user: { id: "made-up" } }], ["only a claimed role", { user: { role: "org_owner", isActive: true } }],
    ["only an admin's email", { user: { email: owner.email } }],
    ["a switched-off admin", { user: { id: gone.id, role: "org_owner", isActive: true } }],
  ];
  for (const [who, session] of pretenders) {
    runtime.session = session;
    runtime.headerValues = { "x-forwarded-for": "203.0.113.1", cookie: "authjs.session-token=forged", authorization: `Bearer ${adminLink}`, "x-user-id": owner.id, "x-admin": "true" };
    for (const token of [mine.token, adminLink, undefined, "nonsense"]) {
      assert.deepEqual(await participantCancelAction(mine.id, token), LIMITED_CANCEL, `cancel: ${who}`);
      assert.deepEqual(await participantRescheduleAction(mine.id, day(6), "11:00", token), LIMITED_MOVE, `move: ${who}`);
    }
  }
  assert.equal(await status(mine.id), "confirmed");
  // The limit isn't what keeps strangers out: with attempts left, the owner's link still needs the owner.
  __resetRateLimitsForTests();
  runtime.session = null;
  await assert.rejects(participantCancelAction(mine.id, adminLink), /Unauthorized/);
  assert.equal((await participantRescheduleAction(mine.id, day(6), "11:00", adminLink)).ok, false);
  assert.equal(await status(mine.id), "confirmed");
});

test("the booking page's limits hold for the same signed-out people", async () => {
  const ask = (email) => confirmBookingAction({ projectId: project.id, dateKey: day(20), time: "10:00", participantName: "Pat", participantEmail: email });
  for (let i = 0; i < 50; i++) await ask(`x${i}-${s}@example.test`);
  for (let i = 0; i < 50; i++) await joinWaitlistAction({ projectId: project.id, name: "Pat", email: `w${i}-${s}@example.test`, dateKey: day(5) });
  for (const session of [null, {}, { user: { id: "made-up" } }, { user: { role: "org_owner" } }, { user: { id: gone.id } }]) {
    runtime.session = session;
    assert.deepEqual(await ask(`late-${s}@example.test`), LIMITED_MOVE);
    assert.deepEqual(await joinWaitlistAction({ projectId: project.id, name: "Pat", email: `late-${s}@example.test`, dateKey: day(5) }), LIMITED_MOVE);
  }
  runtime.session = { user: { id: host.id } };
  assert.notEqual((await ask(`late-${s}@example.test`)).reason, "rate_limited");
});

test("signed-in admins aren't held up, even on a network that has run out, but still only change their own bookings", async () => {
  const done = await book(), mine = await book(), other = await book();
  for (let i = 0; i < 51; i++) { await participantCancelAction(done.id, "nonsense").catch(() => {}); await badMove(done); }
  runtime.session = { user: { id: owner.id } };
  const link = signManageAdminToken(done.id, owner.email);
  for (let i = 0; i < 52; i++) {
    assert.equal((await participantCancelAction(done.id, link)).reason, undefined, `cancellation ${i + 1}`);
    assert.equal((await participantRescheduleAction(mine.id, day(20), "10:00")).reason, "no_admin_available", `move ${i + 1}`);
  }
  assert.equal((await participantRescheduleAction(mine.id, day(6), "12:00")).ok, true);
  runtime.session = { user: { id: stranger.id } };
  await assert.rejects(participantCancelAction(other.id), /Forbidden/);
  assert.equal((await participantRescheduleAction(other.id, day(6), "13:00")).ok, false);
  assert.equal(await status(other.id), "confirmed");
  // Working as an admin doesn't use up the office's attempts for everyone else.
  __resetRateLimitsForTests();
  runtime.session = { user: { id: owner.id } };
  for (let i = 0; i < 60; i++) await participantCancelAction(done.id, link);
  runtime.session = null;
  assert.deepEqual(await participantCancelAction(other.id, other.token), { cancelled: true });
});

const actor = { actorType: "participant", actorLabel: "Pat" };
const places = async (id, dateKey) => (await db.booking.findMany({ where: { projectId: id, dateKey, status: "confirmed" } })).map((b) => `${b.adminId} ${b.time}`);

test("a group moving at the same moment fills every free time once, and nobody loses their booking", async () => {
  const group = await makeProject(owner, [await person("Group Host")]);
  const ids = [];
  for (let i = 0; i < 12; i++) ids.push((await createBooking({ projectId: group.id, dateKey: day(5), time: time(i), participantName: "Pat", participantEmail: `gm${i}-${s}@example.test` })).booking.id);
  const results = await Promise.all(ids.map((id, i) => rescheduleBookingTime(id, day(6), time(i % 4), { keepSameAdminIfPossible: true, actor })));
  const taken = await places(group.id, day(6));
  assert.equal(new Set(taken).size, taken.length, "no time twice");
  const count = (reason) => results.filter((r) => r.reason === reason).length;
  assert.equal(taken.length, results.filter((r) => r.ok).length);
  assert.ok(taken.length + count("busy") >= 4, JSON.stringify(results.map((r) => r.reason ?? "ok")));
  assert.equal(taken.length + (await places(group.id, day(5))).length, 12, "everyone still has exactly one booking");
});

test("a move and a new booking at the same moment can't both get one interviewer", async () => {
  const race = await makeProject(owner, [await person("Race Host")]);
  for (let i = 0; i < 16; i++) {
    const first = await createBooking({ projectId: race.id, dateKey: day(5), time: time(i), participantName: "Pat", participantEmail: `ra${i}-${s}@example.test` });
    await Promise.all([
      createBooking({ projectId: race.id, dateKey: day(6), time: time(i), participantName: "Sam", participantEmail: `rb${i}-${s}@example.test` }),
      new Promise((r) => setTimeout(r, i)).then(() => rescheduleBookingTime(first.booking.id, day(6), time(i), { keepSameAdminIfPossible: i % 2 === 0, actor })),
    ]);
  }
  const taken = await places(race.id, day(6));
  assert.equal(taken.length, 16);
  assert.equal(new Set(taken).size, 16);
});
