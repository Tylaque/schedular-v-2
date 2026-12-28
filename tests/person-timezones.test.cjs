const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, before, after } = require("node:test");
process.env.AUTH_SECRET ??= "person-timezones-test-secret";
process.env.RESEND_API_KEY = "person-timezones-test-key";
process.env.NEXT_PUBLIC_BASE_URL = "https://app.example.test";
for (const key of ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"]) delete process.env[key];

globalThis.React = require("react");
const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const actions = require("../lib/actions.ts");
const manage = require("../app/manage/[bookingId]/actions.ts");
const { createBooking, cancelBooking, hasSchedulingConflict, rescheduleBookingTime } = require("../lib/data/bookings.ts");
const { getConsolidatedAvailability } = require("../lib/data/availability.ts");
const { getTeamAvailabilityWithCapacity, isAdminAvailableForSlot, setAdminRangesForDate } = require("../lib/data/availability-ranges.ts");
const { getAdminDashboardData } = require("../lib/data/dashboard.ts");
const { offerNextWaitlistEntry } = require("../lib/data/waitlist.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const { signManageAdminToken, signManageToken } = require("../lib/manage-token.ts");
const { signWaitlistClaimToken } = require("../lib/waitlist-claim-token.ts");
const { slotsByDay } = require("../lib/slots.ts");
const { zonedTimeToInstant } = require("../lib/timezone.ts");
const ManagePage = require("../app/manage/[bookingId]/page.tsx").default;

const NAIROBI = "Africa/Nairobi", NEW_YORK = "America/New_York", LONDON = "Europe/London", TOKYO = "Asia/Tokyo";
const s = randomUUID().slice(0, 8);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const at = (dateKey, time, zone) => zonedTimeToInstant(dateKey, time, zone).getTime();
/** How a moment reads somewhere, worked out without the app's own code. */
const reads = (ms, timeZone) => ({
  date: new Date(ms).toLocaleDateString("en-US", { timeZone, weekday: "long", month: "long", day: "numeric", year: "numeric" }),
  time: new Date(ms).toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).replace(/\s/g, " "),
});
const projectIds = [], adminIds = [];
let owner, ip = 0;
const freshIp = () => { runtime.headerValues = { "x-forwarded-for": `10.88.0.${++ip}` }; };

async function person(name, extra = {}) {
  const admin = await db.admin.create({ data: { name, initials: "TZ", email: `${name.toLowerCase()}-${s}@example.test`, role: "admin", ...extra } });
  adminIds.push(admin.id);
  return admin;
}
async function makeProject(label, timezone, host, extra = {}) {
  const project = await db.project.create({ data: {
    slug: `ptz-${label}-${s}`, name: `Zones ${label}`, company: "Tests", description: "",
    durationMinutes: 30, availabilityPeriodDays: 20, dailyStart: "00:00", dailyEnd: "24:00", includeWeekends: true,
    minNoticeHours: 0, timezone, bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 50,
    status: "active", availabilityLockDate: new Date(Date.now() + 90 * 86400000), brandingLogoInitial: "Z",
    brandingPrimaryColor: "#111111", brandingSenderName: "Tests", ownerId: owner.id, admins: { create: [{ adminId: host.id }] }, ...extra,
  } });
  projectIds.push(project.id);
  for (const [category, audience] of [
    ...["booking_confirmation", "reschedule_notice", "cancellation_notice"].flatMap((c) => ["participant", "admin", "super_admin"].map((a) => [c, a])),
    ["reminder", "participant"], ["waitlist_offer", "participant"],
  ]) {
    const old = category === "reschedule_notice" ? " was {{old_session_date}} at {{old_session_time}}" : "";
    await db.emailTemplate.create({ data: { category, audience, projectId: project.id, subject: `${category}`, bodyHtml: `<p>{{session_date}} at {{session_time}}${old}</p>` } });
  }
  return project;
}
const book = (project, dateKey, time, extra = {}) =>
  createBooking({ projectId: project.id, dateKey, time, participantName: "Pat", participantEmail: `pat-${randomUUID().slice(0, 8)}@example.test`, ...extra });
async function moments(project) {
  const open = await getConsolidatedAvailability(project.id, day(1), day(12));
  return Object.entries(open).flatMap(([d, times]) => times.map((t) => at(d, t, project.timezone))).sort((a, b) => a - b);
}
const every = (from, to, minutes) => { const out = []; for (let t = from; t < to; t += minutes * 60000) out.push(t); return out; };
const text = (m) => m.html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
async function emailsFrom(action, category, count) {
  // Bookings made by earlier tests send their emails in the background.
  for (let last = -1; last !== runtime.emailSends.length; ) { last = runtime.emailSends.length; await new Promise((r) => setTimeout(r, 300)); }
  const from = runtime.emailSends.length;
  const value = await action();
  const mine = () => runtime.emailSends.slice(from).filter((m) => m.subject.startsWith(category));
  for (let i = 0; i < 100 && mine().length < count; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(mine().length, count, `${category} emails`);
  const byEmail = {};
  for (const m of mine()) assert.equal((byEmail[m.to] ??= text(m)), text(m), "every copy says the same");
  return { value, byEmail };
}

before(async () => {
  globalThis.realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  owner = await person("Owner", { role: "super_admin", timezone: LONDON });
});
after(async () => {
  globalThis.fetch = globalThis.realFetch;
  await db.auditLog.deleteMany({ where: { OR: [{ projectId: { in: projectIds } }, { actorId: { in: adminIds } }] } });
  await db.project.deleteMany({ where: { id: { in: projectIds } } });
  await db.admin.deleteMany({ where: { id: { in: adminIds } } });
  await db.$disconnect();
});

test("until someone chooses a timezone, their hours use each project's, as before", async () => {
  const host = await person("Unset");
  await setAdminRangesForDate(host.id, day(5), [{ startTime: "09:00", endTime: "17:00" }]);
  for (const [label, zone] of [["un1", NEW_YORK], ["un2", TOKYO], ["un3", "UTC"]]) {
    const project = await makeProject(label, zone, host);
    assert.deepEqual(await moments(project), every(at(day(5), "9:00", zone), at(day(5), "17:00", zone), 30), zone);
  }
});

test("hours in someone's own timezone open the same moments in every project", async () => {
  const host = await person("Hoster", { timezone: NAIROBI });
  await setAdminRangesForDate(host.id, day(5), [{ startTime: "09:00", endTime: "17:00" }]);
  const expected = every(at(day(5), "9:00", NAIROBI), at(day(5), "17:00", NAIROBI), 30);
  for (const [label, zone] of [["own1", NEW_YORK], ["own2", TOKYO], ["own3", "Pacific/Kiritimati"], ["own4", "Pacific/Pago_Pago"]]) {
    const project = await makeProject(label, zone, host);
    assert.deepEqual(await moments(project), expected, zone);
  }
  // The booking itself follows the same rule as the page.
  const project = await db.project.findUnique({ where: { slug: `ptz-own1-${s}` } });
  const ny = (ms) => { const d = new Date(ms).toLocaleString("sv-SE", { timeZone: NEW_YORK }); return [d.slice(0, 10), d.slice(11, 16)]; };
  assert.equal((await book(project, ...ny(expected[0]))).ok, true);
  assert.equal((await book(project, ...ny(expected[0] - 1800000))).reason, "no_admin_available");
  assert.equal((await book(project, ...ny(at(day(5), "17:00", NAIROBI)))).reason, "no_admin_available");
});

test("hours up to midnight join the next day's, and a session can cross midnight", async () => {
  const host = await person("Late", { timezone: NAIROBI });
  assert.equal((await setAdminRangesForDate(host.id, day(5), [{ startTime: "22:00", endTime: "24:00" }])).ok, true);
  assert.equal((await setAdminRangesForDate(host.id, day(6), [{ startTime: "0:00", endTime: "2:00" }])).ok, true);
  const project = await makeProject("late", "UTC", host, { durationMinutes: 60, dailyStart: "00:30", dailyEnd: "23:30" });
  assert.deepEqual(await moments(project), every(at(day(5), "22:30", NAIROBI), at(day(6), "1:30", NAIROBI), 60));
  assert.equal((await book(project, day(5), "20:30")).ok, true, "11:30 PM to 12:30 AM in Nairobi");
  for (const bad of [{ startTime: "24:00", endTime: "24:00" }, { startTime: "9:00", endTime: "24:30" }, { startTime: "9:00", endTime: "25:00" }, { startTime: "", endTime: "" }]) {
    assert.equal((await setAdminRangesForDate(host.id, day(7), [bad])).ok, false, JSON.stringify(bad));
  }
});

test("hours keep their clock times when the clocks change", async () => {
  const host = await person("Dst", { timezone: NEW_YORK });
  // New York moves from GMT-5 to GMT-4 on March 9, 2031.
  for (const d of ["2031-03-08", "2031-03-09"]) await db.adminAvailabilityRange.create({ data: { adminId: host.id, dateKey: d, startTime: "09:00", endTime: "17:00" } });
  const free = (d, time) => { const start = at(d, time, "UTC"); return isAdminAvailableForSlot(host.id, { start, end: start + 1800000 }, d, "UTC"); };
  assert.deepEqual([await free("2031-03-08", "13:30"), await free("2031-03-08", "14:00")], [false, true]);
  assert.deepEqual([await free("2031-03-09", "12:30"), await free("2031-03-09", "13:00")], [false, true]);
  assert.deepEqual([await free("2031-03-09", "20:30"), await free("2031-03-09", "21:00")], [true, false]);
});

test("one person can't be booked twice for the same moment by projects in different timezones", async () => {
  const host = await person("Busy", { timezone: "UTC" });
  for (const n of [5, 6]) await setAdminRangesForDate(host.id, day(n), [{ startTime: "0:00", endTime: "24:00" }]);
  const utc = await makeProject("busy1", "UTC", host);
  const tokyo = await makeProject("busy2", TOKYO, host);
  assert.equal((await book(utc, day(5), "18:00")).ok, true);
  // 18:00 UTC is 3:00 the next day in Tokyo.
  assert.equal(await hasSchedulingConflict(host.id, day(6), "3:00", tokyo), true);
  assert.equal(await hasSchedulingConflict(host.id, day(5), "18:00", tokyo), false, "the same clock time is a different moment");
  assert.equal((await book(tokyo, day(6), "3:00")).reason, "no_admin_available");
  assert.ok(!(await moments(tokyo)).includes(at(day(5), "18:00", "UTC")), "and it isn't offered");
  assert.equal((await book(tokyo, day(6), "3:30")).ok, true);

  const team = await getTeamAvailabilityWithCapacity(owner.id, { fromDate: day(5), toDate: day(5) });
  const row = team.find((t) => t.adminId === host.id);
  assert.equal(row.timezone, "UTC");
  assert.ok(!row.capacity[0].bookableTimes.some((t) => /^0?18:(00|30)$/.test(t)), "Team Availability agrees");
});

test("every email shows each person the time where they are, always labelled", async () => {
  const host = await person("Mailer", { timezone: NAIROBI });
  for (const n of [4, 5, 6, 7]) await setAdminRangesForDate(host.id, day(n), [{ startTime: "0:00", endTime: "24:00" }]);
  const project = await makeProject("mail", NEW_YORK, host);
  const email = `mia-${s}@example.test`;
  const zones = { [email]: [TOKYO, "Tokyo time (GMT+9)"], [host.email]: [NAIROBI, "Nairobi time (GMT+3)"], [owner.email]: [LONDON, /London time \(GMT(\+1)?\)/] };
  const check = (byEmail, ms, before) => {
    assert.deepEqual(Object.keys(byEmail).sort(), Object.keys(zones).sort());
    for (const [to, [zone, label]] of Object.entries(zones)) {
      const now = reads(ms, zone);
      assert.ok(byEmail[to].startsWith(`${now.date} at ${now.time} `), `${to}: ${byEmail[to]}`);
      assert.match(byEmail[to], label instanceof RegExp ? label : new RegExp(label.replace(/[()+]/g, "\\$&")));
      if (before) { const was = reads(before, zone); assert.ok(byEmail[to].includes(`was ${was.date} at ${was.time}`), byEmail[to]); }
    }
  };
  const first = at(day(5), "20:30", NEW_YORK), second = at(day(6), "9:00", NEW_YORK);
  const booked = await emailsFrom(() => book(project, day(5), "20:30", { participantEmail: email, participantTimezone: TOKYO }), "booking_confirmation", 6); // sent again when no meeting link could be made
  check(booked.byEmail, first);
  const moved = await emailsFrom(() => rescheduleBookingTime(booked.value.booking.id, day(6), "9:00"), "reschedule_notice", 3);
  check(moved.byEmail, second, first);
  const saved = await db.booking.findUnique({ where: { id: moved.value.newBooking.id } });
  assert.deepEqual([saved.dateKey, saved.time, saved.participantTimezone], [day(6), "9:00", TOKYO], "stored in the project's time; the choice is kept");
  check((await emailsFrom(() => cancelBooking(saved.id), "cancellation_notice", 3)).byEmail, second);

  // A booking from before this change has no saved timezone, so it uses the project's.
  const old = await db.booking.create({ data: { projectId: project.id, adminId: host.id, participantName: "Old", participantEmail: `old-${s}@example.test`, dateKey: day(7), time: "10:00" } });
  const cancelled = await emailsFrom(() => cancelBooking(old.id), "cancellation_notice", 3);
  const ny = reads(at(day(7), "10:00", NEW_YORK), NEW_YORK);
  assert.match(cancelled.byEmail[old.participantEmail], new RegExp(`^${ny.date} at 10:00 AM New York time \\(GMT-[45]\\)$`));
});

test("changing timezones never re-sends a reminder or sends one early", async () => {
  const host = await person("Reminded");
  const project = await makeProject("remind", NEW_YORK, host, { reminderSchedules: { create: [{ hoursBefore: 24, label: "24h" }, { hoursBefore: 1, label: "1h" }] } });
  const local = (ms) => { const d = new Date(ms).toLocaleString("sv-SE", { timeZone: NEW_YORK }); return { dateKey: d.slice(0, 10), time: d.slice(11, 16) }; };
  const make = (name, hours, zone = null) => db.booking.create({ data: { projectId: project.id, adminId: host.id, participantName: name, participantEmail: `${name}-${s}@example.test`, participantTimezone: zone, ...local(Date.now() + hours * 3600000) } });
  const due = await make("due", 24), near = await make("near", 1), later = await make("later", 40);
  const mine = [due, near, later].map((b) => b.participantEmail);
  const run = async () => { const from = runtime.emailSends.length; await sendReminders(); return runtime.emailSends.slice(from).filter((m) => mine.includes(m.to)); };

  assert.deepEqual((await run()).map((m) => m.to).sort(), [due.participantEmail, near.participantEmail].sort());
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", LONDON, NAIROBI]) {
    await db.booking.updateMany({ where: { projectId: project.id }, data: { participantTimezone: zone } });
    await db.admin.updateMany({ where: { id: { in: [host.id, owner.id] } }, data: { timezone: zone } });
    assert.deepEqual(await run(), [], zone);
  }
  await db.admin.update({ where: { id: owner.id }, data: { timezone: LONDON } });

  const tokyo = await make("tokyo", 24, TOKYO);
  mine.push(tokyo.participantEmail);
  const [message, ...rest] = await run();
  assert.equal(rest.length, 0);
  const when = reads(at(tokyo.dateKey, tokyo.time, NEW_YORK), TOKYO);
  assert.equal(text(message), `${when.date} at ${when.time} Tokyo time (GMT+9)`);
});

test("a participant's choice is saved from the booking page, manage page and waitlist", async () => {
  const host = await person("Chosen", { timezone: "UTC" });
  for (const n of [5, 6]) await setAdminRangesForDate(host.id, day(n), [{ startTime: "9:00", endTime: "17:00" }]);
  const project = await makeProject("choice", "UTC", host);
  const email = `cho-${s}@example.test`;
  const zoneOf = async (where) => (await db.booking.findFirst({ where: { projectId: project.id, status: "confirmed", ...where } }))?.participantTimezone;
  const confirm = (time, participantTimezone, participantEmail) => { freshIp(); return actions.confirmBookingAction({ projectId: project.id, dateKey: day(5), time, participantName: "Cho", participantEmail, participantTimezone }); };

  assert.equal((await confirm("9:00", TOKYO, email)).ok, true);
  assert.equal(await zoneOf({ participantEmail: email }), TOKYO);
  for (const [i, bad] of ["Not/AZone", "<b>", "", 7, null].entries()) {
    assert.equal((await confirm(`${10 + i}:00`, bad, `bad${i}-${s}@example.test`)).ok, true, "a bad timezone never blocks a booking");
    assert.equal(await zoneOf({ participantEmail: `bad${i}-${s}@example.test` }), null);
  }

  const booking = await db.booking.findFirst({ where: { projectId: project.id, participantEmail: email } });
  const token = signManageToken(booking.id, email);
  const open = async (t) => (await ManagePage({ params: Promise.resolve({ bookingId: booking.id }), searchParams: Promise.resolve({ token: t }) })).props;
  assert.deepEqual([(await open(token)).initialZone, (await open(token)).remembersZone], [TOKYO, true]);
  const hostToken = signManageAdminToken(booking.id, host.email);
  assert.deepEqual([(await open(hostToken)).initialZone, (await open(hostToken)).remembersZone], ["UTC", false]);

  freshIp();
  assert.equal((await manage.saveParticipantTimezoneAction(booking.id, LONDON, token)).ok, true);
  assert.equal(await zoneOf({ id: booking.id }), LONDON);
  for (const [zone, t] of [[NAIROBI, hostToken], [NAIROBI, "nope"], [NAIROBI, signManageToken("other", email)], ["Not/AZone", token]]) {
    assert.equal((await manage.saveParticipantTimezoneAction(booking.id, zone, t)).ok, false);
  }
  const same = await db.booking.findUnique({ where: { id: booking.id } });
  assert.deepEqual([same.participantTimezone, same.dateKey, same.time], [LONDON, booking.dateKey, booking.time], "the session hasn't moved");

  await actions.joinWaitlistAction({ projectId: project.id, name: "Wes", email: `wes-${s}@example.test`, timezone: TOKYO });
  const entry = await db.waitlistEntry.findFirst({ where: { projectId: project.id } });
  assert.equal(entry.timezone, TOKYO);
  const offer = await emailsFrom(() => offerNextWaitlistEntry(project.id, day(6), "16:00"), "waitlist_offer", 1);
  const when = reads(at(day(6), "16:00", "UTC"), TOKYO);
  assert.equal(offer.byEmail[entry.email], `${when.date} at ${when.time} Tokyo time (GMT+9)`);
  const offered = await db.waitlistEntry.findUnique({ where: { id: entry.id } });
  assert.equal((await actions.claimWaitlistOfferAction(entry.id, signWaitlistClaimToken(entry.id, offered.expiresAt), NAIROBI)).ok, true);
  assert.equal(await zoneOf({ participantEmail: entry.email }), NAIROBI);
});

test("changing your own timezone saves only yours, and your sessions list follows it", async () => {
  const host = await person("Lister");
  const project = await makeProject("list", NEW_YORK, host);
  const booking = await db.booking.create({ data: { projectId: project.id, adminId: host.id, participantName: "L", participantEmail: `l-${s}@example.test`, dateKey: day(5), time: "20:30" } });
  const when = async () => (await getAdminDashboardData(host.id)).sessions[0].when;
  assert.match(await when(), /· 8:30 PM · New York time \(GMT-[45]\)$/);
  runtime.session = { user: { id: host.id, name: host.name, email: host.email, role: "admin" }, expires: new Date(Date.now() + 600000).toISOString() };
  try {
    assert.equal((await actions.updateMyTimezoneAction("Not/AZone")).ok, false);
    assert.equal((await actions.updateMyTimezoneAction(NAIROBI)).ok, true);
  } finally { runtime.session = null; }
  assert.equal((await db.admin.findUnique({ where: { id: host.id } })).timezone, NAIROBI);
  assert.equal((await db.admin.findUnique({ where: { id: owner.id } })).timezone, LONDON);
  assert.match(await when(), new RegExp(`· ${reads(at(day(5), "20:30", NEW_YORK), NAIROBI).time} · Nairobi time \\(GMT\\+3\\)$`));
  const same = await db.booking.findUnique({ where: { id: booking.id } });
  assert.deepEqual([same.dateKey, same.time], [day(5), "20:30"]);
});

test("booking page times are grouped by the viewer's own days", () => {
  const days = slotsByDay({ "2031-01-06": ["9:00", "20:30"], "2031-01-07": ["9:00"] }, NEW_YORK, TOKYO);
  assert.deepEqual(Object.fromEntries(Object.entries(days).map(([d, list]) => [d, list.map((x) => `${x.label} = ${x.dateKey} ${x.time}`)])), {
    "2031-01-06": ["11:00 PM = 2031-01-06 9:00"],
    "2031-01-07": ["10:30 AM = 2031-01-06 20:30", "11:00 PM = 2031-01-07 9:00"],
  });
  // London's clocks go back on October 26, 2031, so 1:30 AM happens twice.
  assert.deepEqual(slotsByDay({ "2031-10-26": ["0:30", "1:30", "2:30"] }, "UTC", LONDON)["2031-10-26"].map((x) => x.label),
    ["1:30 AM (GMT+1)", "1:30 AM (GMT)", "2:30 AM"]);
});
