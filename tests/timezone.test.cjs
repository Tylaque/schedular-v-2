const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, before, after } = require("node:test");
process.env.AZURE_AD_TENANT_ID ??= "9f6e83db-7a61-4c31-a5d8-1df830f649bf";
process.env.RESEND_API_KEY = "";

const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const tz = require("../lib/timezone.ts");
const { searchTimezones } = require("../lib/timezone-options.ts");
const { bookingToUtcISO } = require("../lib/data/zoom.ts");
const { createProjectAction, updateProjectAction } = require("../lib/actions.ts");
const { getConsolidatedAvailability } = require("../lib/data/availability.ts");
const { getProjectBySlug } = require("../lib/data/projects.ts");

const s = randomUUID().slice(0, 8);
const DAY = 86400000;
let owner;
const input = (timezone, extra = {}) => ({
  name: `Zones ${s}`, company: "Tests", description: "", durationMinutes: 30,
  dailyStart: "00:00", dailyEnd: "06:00", includeWeekends: true, minNoticeHours: 0,
  timezone, bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 10,
  sessionCapacity: 1, availabilityLockDate: new Date(Date.now() + 90 * DAY),
  branding: { logoInitial: "TZ", primaryColor: "#111111", senderName: "Tests" },
  availabilityPeriodDays: 365, adminIds: [owner.id], status: "active", ...extra,
});

before(async () => {
  owner = await db.admin.create({ data: { name: "Zone Owner", initials: "ZO", email: `zone-${s}@example.test`, role: "super_admin" } });
  runtime.session = { user: { id: owner.id, role: owner.role }, expires: new Date(Date.now() + 600_000).toISOString() };
});
after(async () => {
  runtime.session = null;
  await db.project.deleteMany({ where: { ownerId: owner.id } });
  await db.admin.delete({ where: { id: owner.id } });
  await db.$disconnect();
});

test("start times are right in each zone, including on days the clocks change", () => {
  const cases = [
    ["2027-01-05", "9:00", "Africa/Nairobi", "2027-01-05T06:00:00.000Z"],
    ["2027-01-05", "20:30", "America/New_York", "2027-01-06T01:30:00.000Z"],
    ["2027-07-05", "09:00", "Europe/London", "2027-07-05T08:00:00.000Z"],
    ["2027-01-05", "9:00", "Asia/Kolkata", "2027-01-05T03:30:00.000Z"],
    // US clocks go forward at 2:00 on Mar 14 and back at 2:00 on Nov 7, 2027.
    ["2027-03-14", "1:00", "America/New_York", "2027-03-14T06:00:00.000Z"],
    ["2027-03-14", "3:00", "America/New_York", "2027-03-14T07:00:00.000Z"],
    ["2027-11-07", "0:30", "America/New_York", "2027-11-07T04:30:00.000Z"],
    ["2027-11-07", "9:00", "America/New_York", "2027-11-07T14:00:00.000Z"],
    // UK clocks go forward at 1:00 on Mar 28 and back at 2:00 on Oct 31, 2027.
    ["2027-03-28", "0:30", "Europe/London", "2027-03-28T00:30:00.000Z"],
    ["2027-10-31", "0:30", "Europe/London", "2027-10-30T23:30:00.000Z"],
    ["2027-01-05", "9:00", "Not/AZone", "2027-01-05T09:00:00.000Z"],
  ];
  for (const [date, time, zone, utc] of cases) assert.equal(bookingToUtcISO(date, time, zone), utc, `${date} ${time} ${zone}`);
  assert.equal(tz.localTimeExists("2027-03-14", "2:30", "America/New_York"), false);
  assert.equal(tz.localTimeExists("2027-03-14", "3:00", "America/New_York"), true);
  assert.equal(tz.localTimeExists("2027-11-07", "1:30", "America/New_York"), true);
  assert.equal(tz.todayKeyIn("America/New_York", new Date("2027-01-06T01:00:00Z")), "2027-01-05");
});

test("labels use the offset on that day", () => {
  assert.equal(tz.zoneLabel("Africa/Nairobi"), "Nairobi time (GMT+3)");
  assert.equal(tz.zoneLabel("America/New_York", new Date("2027-01-05T12:00:00Z")), "New York time (GMT-5)");
  assert.equal(tz.zoneLabel("America/New_York", new Date("2027-07-05T12:00:00Z")), "New York time (GMT-4)");
  assert.equal(tz.zoneLabel("Asia/Kolkata"), "Kolkata time (GMT+5:30)");
  assert.equal(tz.zoneLabel("EST5"), "UTC");
  assert.equal(tz.clockIn("Africa/Nairobi", new Date("2027-01-05T21:05:00Z")), "12:05 AM");
});

test("search finds places by city, country, common name and offset", () => {
  const top = (query) => searchTimezones(query)[0]?.zone;
  assert.equal(top("nairobi"), "Africa/Nairobi");
  assert.equal(top("Kenya"), "Africa/Nairobi");
  assert.equal(top("india"), "Asia/Kolkata");
  assert.equal(top("new york"), "America/New_York");
  assert.equal(top("sao paulo"), "America/Sao_Paulo");
  assert.equal(top("uk"), "Europe/London");
  assert.ok(searchTimezones("usa").length >= 6);
  assert.ok(searchTimezones("gmt+3").some((o) => o.zone === "Africa/Nairobi"));
  assert.ok(searchTimezones("gmt+3").every((o) => o.offset === "GMT+3"));
  assert.deepEqual(searchTimezones("zzzz"), []);
  assert.ok(searchTimezones("").every((o) => tz.isValidTimeZone(o.zone)), "everything offered is accepted by the server");
});

test("invalid timezones are refused, and can't be changed while sessions are upcoming", async () => {
  for (const bad of ["", "Nairobi", "EST", "GMT+3", "Etc/GMT+3", "Africa/Nowhere", null]) {
    assert.deepEqual(await createProjectAction(input(bad)), { ok: false, reason: tz.TIMEZONE_ERROR }, String(bad));
  }
  assert.equal(await db.project.count({ where: { ownerId: owner.id } }), 0);
  await assert.rejects(createProjectAction(input("America/New_York")), /NEXT_REDIRECT/);
  const project = await db.project.findFirst({ where: { ownerId: owner.id } });
  const save = (timezone, extra) => updateProjectAction(project.slug, input(timezone, extra));
  const zone = async () => (await getProjectBySlug(project.slug)).timezone;

  assert.deepEqual(await save("GMT+3"), { ok: false, reason: tz.TIMEZONE_ERROR });
  const booking = await db.booking.create({ data: { projectId: project.id, adminId: owner.id, participantName: "P", participantEmail: `p-${s}@example.test`, dateKey: new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10), time: "9:00" } });
  const refused = await save("Africa/Nairobi", { adminIds: [], description: "x" });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /^This project has 1 upcoming session, so its timezone can't be changed\./);
  const kept = await db.project.findUnique({ where: { id: project.id }, include: { admins: true } });
  assert.deepEqual([kept.timezone, kept.description, kept.admins.length], ["America/New_York", "", 1], "a refused save changes nothing");
  assert.equal((await save("America/New_York", { description: "other changes still save" })).ok, true);

  await db.booking.update({ where: { id: booking.id }, data: { status: "cancelled" } });
  assert.equal((await save("Africa/Nairobi")).ok, true);
  assert.equal(await zone(), "Africa/Nairobi");

  // A project saved before the check existed can still save its other settings.
  await db.project.update({ where: { id: project.id }, data: { timezone: "EST5" } });
  assert.equal((await save("EST5")).ok, true);
  assert.equal((await save("EST6")).ok, false);
});

test("a time the clocks skip is never offered", async () => {
  const project = await db.project.findFirst({ where: { ownerId: owner.id } });
  await db.project.update({ where: { id: project.id }, data: { timezone: "America/New_York" } });
  // The next US spring change: the second Sunday in March.
  const now = new Date();
  let change;
  for (let year = now.getUTCFullYear(); !change; year++) {
    const first = new Date(Date.UTC(year, 2, 1)).getUTCDay();
    const day = new Date(Date.UTC(year, 2, 8 + ((7 - first) % 7)));
    if (day.getTime() > now.getTime() + 2 * DAY) change = day;
  }
  const keys = [change, new Date(change.getTime() + DAY)].map((d) => d.toISOString().slice(0, 10));
  await db.project.update({ where: { id: project.id }, data: { availabilityPeriodDays: 400 } });
  await db.adminAvailabilityRange.createMany({ data: keys.map((dateKey) => ({ adminId: owner.id, dateKey, startTime: "00:00", endTime: "06:00" })) });
  const slots = await getConsolidatedAvailability(project.id);
  assert.deepEqual(slots[keys[0]], ["0:00", "0:30", "1:00", "1:30", "3:00", "3:30", "4:00", "4:30", "5:00", "5:30"]);
  assert.equal(slots[keys[1]].length, 12);
});
