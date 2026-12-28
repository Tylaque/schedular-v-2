const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, before, after, beforeEach, afterEach, mock } = require("node:test");
process.env.RESEND_API_KEY = "reminder-test-key";

const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const { sendReminders } = require("../lib/data/reminders.ts");

const MIN = 60000;
const HOUR = 60 * MIN;
const s = randomUUID().slice(0, 8);
let admin;
let n = 0;

// Far enough ahead that no other test's bookings are nearby.
const START = Date.parse("2031-03-05T00:30:00Z"); // 7:30 PM the day before in New York

before(async () => {
  admin = await db.admin.create({ data: { name: "Rem", initials: "RM", email: `rem-${s}@example.test`, role: "super_admin" } });
});
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: START });
  runtime.emailSends.length = 0;
});
afterEach(async () => {
  mock.timers.reset();
  const mine = { project: { ownerId: admin.id } };
  await db.notificationLog.deleteMany({ where: mine });
  await db.project.deleteMany({ where: { ownerId: admin.id } });
});
after(async () => {
  await db.admin.delete({ where: { id: admin.id } });
  await db.$disconnect();
});

const makeProject = (timezone, hours = [72, 24, 1]) => db.project.create({ data: {
  slug: `rem-${s}-${n++}`, name: "Rem", company: "T", description: "", durationMinutes: 30, availabilityPeriodDays: 30,
  dailyStart: "00:00", dailyEnd: "23:30", includeWeekends: true, minNoticeHours: 0, timezone, bookingDeadlineDays: 0,
  bufferMinutes: 0, maxSessionsPerAdminPerDay: 10, availabilityLockDate: new Date(START + 90 * 24 * HOUR), status: "active",
  brandingLogoInitial: "R", brandingPrimaryColor: "#111111", brandingSenderName: "T", ownerId: admin.id,
  emailTemplates: { create: { category: "reminder", audience: "participant", subject: "Reminder", bodyHtml: "<p>{{session_time}}</p>" } },
  reminderSchedules: { create: hours.map((hoursBefore) => ({ hoursBefore, label: `${hoursBefore}h` })) },
} });

/** Books a session starting this long after START, written in the project's local time. */
function book(project, afterMs, email = `p${n++}-${s}@example.test`) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: project.timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(START + afterMs)).map((p) => [p.type, p.value]));
  return db.booking.create({ data: {
    projectId: project.id, adminId: admin.id, participantName: "P", participantEmail: email,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`, time: `${Number(parts.hour)}:${parts.minute}`,
  } });
}
async function run() {
  const from = runtime.emailSends.length;
  const result = await sendReminders();
  assert.equal(result.errors, 0);
  return runtime.emailSends.slice(from).map((m) => m.to).sort();
}
/** Exactly what the previous version recorded: no dedupKey. */
const oldStyleLog = (booking, hoursBefore, agoMs) => db.notificationLog.create({ data: {
  category: "reminder", projectId: booking.projectId, recipientEmail: booking.participantEmail, recipientRole: "participant",
  subject: "s", renderedBody: "b", status: "sent", hoursBefore, createdAt: new Date(Date.now() - agoMs),
} });

test("1, 24 and 72 hour reminders go out in every zone, including US evenings", async () => {
  for (const zone of ["America/New_York", "Pacific/Honolulu", "Europe/London", "Africa/Nairobi", "Asia/Kolkata", "Pacific/Kiritimati"]) {
    const project = await makeProject(zone);
    const emails = [];
    for (const h of [1, 24, 72]) emails.push((await book(project, h * HOUR)).participantEmail);
    assert.deepEqual(await run(), emails.sort(), zone);
    assert.deepEqual(await run(), [], `${zone}: nothing twice`);
  }
});

test("run every 15 minutes, each reminder goes out once, 45 to 75 minutes early at worst", async () => {
  const project = await makeProject("America/New_York", [1]);
  const starts = {};
  for (let m = 60; m <= 240; m += 15) starts[(await book(project, m * MIN)).participantEmail] = START + m * MIN;
  const lead = {};
  for (let now = START; now <= START + 4 * HOUR; now += 15 * MIN) {
    mock.timers.setTime(now);
    for (const email of await run()) {
      assert.equal(lead[email], undefined, "sent once only");
      lead[email] = (starts[email] - now) / MIN;
    }
  }
  assert.equal(Object.keys(lead).length, Object.keys(starts).length);
  assert.ok(Object.values(lead).every((minutes) => minutes >= 45 && minutes <= 75), JSON.stringify(lead));
});

test("deploying does not repeat reminders the old version already sent, even across midnight UTC", async () => {
  const project = await makeProject("America/New_York");
  for (const h of [1, 24, 72]) {
    for (const ago of [5, 45, 105]) await oldStyleLog(await book(project, h * HOUR), h, ago * MIN);
  }
  assert.deepEqual(await run(), []);
  mock.timers.setTime(START + 15 * MIN);
  assert.deepEqual(await run(), []);
});

test("the first run sends no backlog: sessions between reminder times stay quiet", async () => {
  const project = await makeProject("Africa/Nairobi");
  for (const h of [-3, -0.25, 2, 6, 12, 20, 22, 26, 36, 48, 60, 70, 75, 100]) await book(project, h * HOUR);
  assert.deepEqual(await run(), []);
  const due = await book(project, 72 * HOUR);
  assert.deepEqual(await run(), [due.participantEmail], "only what is due at this moment");
});

test("starting again after a long gap sends no backlog", async () => {
  const project = await makeProject("UTC");
  for (let h = 1; h <= 100; h++) await book(project, h * HOUR + 30 * MIN);
  mock.timers.setTime(START + 48 * HOUR);
  const sent = await run();
  assert.ok(sent.length <= 3, `at most one session per reminder time, got ${sent.length}`);
});

test("someone with two sessions close together is reminded about both, once each", async () => {
  const project = await makeProject("UTC", [1]);
  const email = `two-${s}@example.test`;
  await book(project, 45 * MIN, email);
  await book(project, 75 * MIN, email);
  assert.deepEqual(await run(), [email, email]);
  assert.deepEqual(await run(), []);
});

test("two reminder jobs running at once still send one email", async () => {
  const project = await makeProject("UTC", [1]);
  const { participantEmail } = await book(project, HOUR);
  await Promise.all([sendReminders(), sendReminders(), sendReminders()]);
  assert.deepEqual(runtime.emailSends.map((m) => m.to), [participantEmail]);
  const log = await db.notificationLog.findMany({ where: { projectId: project.id } });
  assert.deepEqual(log.map((l) => l.status), ["sent"]);
});

test("missing email settings fail loudly and lose nothing", async () => {
  const project = await makeProject("UTC", [1]);
  const { participantEmail } = await book(project, HOUR);
  const mode = process.env.NODE_ENV;
  const sender = process.env.EMAIL_FROM;
  process.env.NODE_ENV = "production";
  delete process.env.EMAIL_FROM;
  try {
    await assert.rejects(sendReminders(), /EMAIL_FROM is required/);
  } finally {
    process.env.NODE_ENV = mode;
    if (sender !== undefined) process.env.EMAIL_FROM = sender;
  }
  assert.deepEqual(await run(), [participantEmail], "sent once the setting is fixed");
});
