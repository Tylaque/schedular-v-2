const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { after, beforeEach, test } = require("node:test");
const { db } = require("../lib/db.ts");
const { zonedTimeToInstant } = require("../lib/timezone.ts");
const { provisionMeeting, updateMeeting } = require("../lib/data/meetings.ts");
const { rescheduleBookingTime } = require("../lib/data/bookings.ts");

const suffix = randomUUID();
const adminIds = [];
const projectIds = [];
const realFetch = globalThis.fetch;
let calls = [];
let eventReply;

beforeEach(() => {
  calls = [];
  eventReply = { status: 201, body: { id: "event-1", onlineMeeting: { joinUrl: "https://teams.example/invite" } } };
  globalThis.fetch = async (url, init) => {
    calls.push({ method: init.method, path: String(url).split("/me/")[1], body: init.body && JSON.parse(init.body) });
    const reply = init.method === "PATCH" ? { status: 200, body: {} }
      : String(url).endsWith("/onlineMeetings")
        ? { status: 201, body: { id: "meeting-1", joinWebUrl: "https://teams.example/standalone" } }
        : eventReply;
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  await db.booking.deleteMany({ where: { projectId: { in: projectIds } } });
  await db.project.deleteMany({ where: { id: { in: projectIds } } });
  await db.admin.deleteMany({ where: { id: { in: adminIds } } });
  await db.$disconnect();
});

async function setup({ timezone = "Africa/Nairobi", durationMinutes = 45, dateKey = "2027-06-01", time = "9:00" } = {}) {
  const n = projectIds.length;
  const admin = await db.admin.create({
    data: {
      name: "Teams Test", initials: "TT", email: `teams-${n}-${suffix}@example.test`, accountType: "organizational",
      accounts: { create: {
        type: "oidc", provider: "azure-ad", providerAccountId: `teams-${n}-${suffix}`,
        access_token: "test-access", refresh_token: "test-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
      } },
    },
  });
  adminIds.push(admin.id);
  const project = await db.project.create({
    data: {
      slug: `teams-${n}-${suffix}`, name: "Teams", company: "Test", description: "Test", durationMinutes,
      availabilityPeriodDays: 30, dailyStart: "00:00", dailyEnd: "23:45", includeWeekends: true, minNoticeHours: 0,
      timezone, bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 10,
      availabilityLockDate: new Date("2030-01-01"), brandingLogoInitial: "T", brandingPrimaryColor: "#000000",
      brandingSenderName: "Test", meetingPlatformPreference: "teams", ownerId: admin.id,
      admins: { create: { adminId: admin.id } },
    },
  });
  projectIds.push(project.id);
  const booking = await db.booking.create({
    data: {
      projectId: project.id, adminId: admin.id, participantName: "Pat", participantEmail: "pat@example.test", dateKey, time,
    },
  });
  return { admin, project, booking };
}

test("session times are real moments, including when the clocks change", () => {
  const cases = [
    ["Africa/Nairobi", "2027-06-01", "9:00", "2027-06-01T06:00:00.000Z"],
    ["Asia/Kolkata", "2027-06-01", "09:00", "2027-06-01T03:30:00.000Z"],
    ["Europe/London", "2027-03-27", "9:00", "2027-03-27T09:00:00.000Z"],
    ["Europe/London", "2027-03-28", "0:30", "2027-03-28T00:30:00.000Z"],
    ["Europe/London", "2027-03-28", "1:30", "2027-03-28T01:30:00.000Z"], // skipped: becomes 2:30
    ["Europe/London", "2027-03-28", "9:00", "2027-03-28T08:00:00.000Z"],
    ["Europe/London", "2027-10-31", "1:30", "2027-10-31T00:30:00.000Z"], // happens twice: first
    ["Europe/London", "2027-10-31", "9:00", "2027-10-31T09:00:00.000Z"],
    ["America/New_York", "2027-03-14", "1:00", "2027-03-14T06:00:00.000Z"],
    ["America/New_York", "2027-03-14", "9:00", "2027-03-14T13:00:00.000Z"],
    ["Australia/Sydney", "2027-04-04", "1:00", "2027-04-03T14:00:00.000Z"],
    ["Australia/Sydney", "2027-10-03", "9:00", "2027-10-02T22:00:00.000Z"],
    ["UTC", "2027-01-01", "0:00", "2027-01-01T00:00:00.000Z"],
  ];
  for (const [zone, dateKey, time, expected] of cases) {
    assert.equal(zonedTimeToInstant(dateKey, time, zone)?.toISOString(), expected, `${zone} ${dateKey} ${time}`);
  }
  for (const bad of ["Nairobi", "GMT+3", ""]) assert.equal(zonedTimeToInstant("2027-06-01", "9:00", bad), null);
});

test("a new Teams booking sends the right time and length and saves the invite's link", async () => {
  const { project, booking } = await setup();
  await provisionMeeting(project.id, booking.id);
  assert.equal(calls.length, 1, "one calendar invite, no separate meeting");
  const [event] = calls;
  assert.equal(event.path, "events");
  assert.deepEqual(event.body.start, { dateTime: "2027-06-01T06:00:00.000Z", timeZone: "UTC" });
  assert.deepEqual(event.body.end, { dateTime: "2027-06-01T06:45:00.000Z", timeZone: "UTC" });
  const saved = await db.booking.findUnique({ where: { id: booking.id } });
  assert.equal(saved.teamsJoinUrl, "https://teams.example/invite");
  assert.equal(saved.teamsProvisionStatus, "provisioned");
});

test("without a calendar invite, the meeting's own link is saved", async () => {
  const { project, booking } = await setup();
  eventReply = { status: 500, body: {} };
  await provisionMeeting(project.id, booking.id);
  const saved = await db.booking.findUnique({ where: { id: booking.id } });
  assert.equal(saved.teamsJoinUrl, "https://teams.example/standalone");
});

test("moving a session sends the right time and length", async () => {
  const { project, booking } = await setup({ timezone: "Europe/London", durationMinutes: 60 });
  await db.booking.update({ where: { id: booking.id }, data: { meetingPlatform: "teams", calendarEventId: "event-1", dateKey: "2027-03-28", time: "9:00" } });
  await updateMeeting(project.id, booking.id);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].path, "events/event-1");
  assert.ok(!calls.some((c) => c.method === "POST"), "nothing new is created");
  assert.equal(calls[0].body.start.dateTime, "2027-03-28T08:00:00.000Z");
  assert.equal(calls[0].body.end.dateTime, "2027-03-28T09:00:00.000Z");
});

test("an invalid project timezone sends nothing and is flagged", async () => {
  const { project, booking } = await setup({ timezone: "Nairobi" });
  await provisionMeeting(project.id, booking.id);
  assert.equal(calls.length, 0);
  const saved = await db.booking.findUnique({ where: { id: booking.id } });
  assert.equal(saved.teamsProvisionStatus, "failed_unknown");
  assert.match(saved.teamsErrorDetail, /timezone/);
});

test("rescheduling twice keeps the Teams link and updates Teams each time", async () => {
  const { admin, project, booking } = await setup();
  await db.adminAvailabilityRange.createMany({
    data: ["2027-06-02", "2027-06-03"].map((dateKey) => ({ adminId: admin.id, dateKey, startTime: "00:00", endTime: "23:45" })),
  });
  await provisionMeeting(project.id, booking.id);
  let id = booking.id;
  for (const [dateKey, expected] of [["2027-06-02", "2027-06-02T07:00:00.000Z"], ["2027-06-03", "2027-06-03T07:00:00.000Z"]]) {
    calls = [];
    const result = await rescheduleBookingTime(id, dateKey, "10:00", { keepSameAdminIfPossible: true });
    assert.equal(result.ok, true);
    id = result.newBooking.id;
    for (let i = 0; i < 100 && !calls.some((c) => c.method === "PATCH"); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(calls.find((c) => c.method === "PATCH")?.body.start.dateTime, expected);
    const saved = await db.booking.findUnique({ where: { id } });
    assert.equal(saved.teamsJoinUrl, "https://teams.example/invite");
    assert.equal(saved.calendarEventId, "event-1");
  }
});
