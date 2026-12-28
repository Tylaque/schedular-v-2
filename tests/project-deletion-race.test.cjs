// Needs a full PostgreSQL server: createBooking uses several connections at once.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, after } = require("node:test");
process.env.RESEND_API_KEY = "";
const { db } = require("../lib/db.ts");
const { createBooking } = require("../lib/data/bookings.ts");
const { deleteProject, lockLiveProject } = require("../lib/data/project-deletion.ts");
const { updateProject, TimezoneLockedError } = require("../lib/data/projects.ts");
const { setAdminRangesForDate } = require("../lib/data/availability-ranges.ts");

after(() => db.$disconnect());

test("a timezone change waits for a booking being made, then is refused", async () => {
  const s = randomUUID().slice(0, 8);
  const admin = await db.admin.create({ data: { name: "Zone race", initials: "ZR", email: `zrace-${s}@example.test`, role: "org_owner" } });
  const settings = {
    name: "Zone race", company: "Tests", description: "", durationMinutes: 30, availabilityPeriodDays: 30,
    dailyStart: "09:00", dailyEnd: "17:00", includeWeekends: true, minNoticeHours: 0, bookingDeadlineDays: 0,
    bufferMinutes: 0, maxSessionsPerAdminPerDay: 10, sessionCapacity: 1, status: "active",
    availabilityLockDate: new Date(Date.now() + 90 * 86400000),
  };
  const project = await db.project.create({ data: {
    ...settings, slug: `zrace-${s}`, timezone: "UTC", brandingLogoInitial: "Z", brandingPrimaryColor: "#111111", brandingSenderName: "T",
  } });
  try {
    let release, locked;
    const gate = new Promise((r) => { release = r; });
    const isLocked = new Promise((r) => { locked = r; });
    const booking = db.$transaction(async (tx) => {
      assert.equal(await lockLiveProject(tx, project.id), true);
      locked();
      await gate;
      await tx.booking.create({ data: { projectId: project.id, adminId: admin.id, participantName: "P", participantEmail: "p@example.test", dateKey: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10), time: "10:00" } });
    }, { timeout: 10000 });
    await isLocked;
    let finished = false;
    const change = updateProject(project.slug, {
      ...settings, timezone: "Africa/Nairobi", adminIds: [], branding: { logoInitial: "Z", primaryColor: "#111111", senderName: "T" },
    }).then(() => null, (err) => err).finally(() => { finished = true; });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(finished, false, "the change waits for the booking in progress");
    release();
    await booking;
    assert.ok((await change) instanceof TimezoneLockedError);
    assert.equal((await db.project.findUnique({ where: { id: project.id } })).timezone, "UTC");
  } finally {
    await db.project.delete({ where: { id: project.id } });
    await db.admin.delete({ where: { id: admin.id } });
  }
});

test("a booking and a deletion at the same moment can never both succeed", async () => {
  const s = randomUUID().slice(0, 8);
  const dateKey = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const admin = await db.admin.create({ data: { name: "Race", initials: "RC", email: `race-${s}@example.test`, role: "org_owner", accountType: "organizational" } });
  const actor = { id: admin.id, label: "Race" };
  const make = (i) => db.project.create({ data: {
    slug: `race-${s}-${i}`, name: `Race ${i}`, company: "Tests", description: "", durationMinutes: 30, availabilityPeriodDays: 30,
    dailyStart: "09:00", dailyEnd: "17:00", includeWeekends: true, minNoticeHours: 0, timezone: "UTC", bookingDeadlineDays: 0,
    bufferMinutes: 0, maxSessionsPerAdminPerDay: 100, availabilityLockDate: new Date(Date.now() + 90 * 86400000),
    brandingLogoInitial: "R", brandingPrimaryColor: "#111111", brandingSenderName: "T", status: "active",
    admins: { create: [{ adminId: admin.id }] },
  } });
  try {
    assert.equal((await setAdminRangesForDate(admin.id, dateKey, [{ startTime: "09:00", endTime: "17:00" }])).ok, true);

    // Deletion starts while a booking is half-made: it must wait, then refuse.
    const held = await make("held");
    let release;
    const gate = new Promise((r) => { release = r; });
    let locked;
    const isLocked = new Promise((r) => { locked = r; });
    const booking = db.$transaction(async (tx) => {
      assert.equal(await lockLiveProject(tx, held.id), true);
      locked();
      await gate;
      await tx.booking.create({ data: { projectId: held.id, adminId: admin.id, participantName: "P", participantEmail: "p@example.test", dateKey, time: "16:30" } });
    }, { timeout: 10000 });
    await isLocked;
    let finished = false;
    const deletion = deleteProject(held.id, held.name, actor).finally(() => { finished = true; });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(finished, false, "deletion waits for the booking in progress");
    release();
    await booking;
    assert.deepEqual(await deletion, { ok: false, reason: "upcoming_bookings", upcoming: 1 });

    const outcomes = { booked: 0, deleted: 0 };
    for (let i = 0; i < 8; i++) {
      const project = await make(i);
      const time = `${String(9 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`;
      const [booked, deleted] = await Promise.all([
        createBooking({ projectId: project.id, dateKey, time, participantName: "P", participantEmail: `p${i}-${s}@example.test` }),
        new Promise((r) => setTimeout(r, i * 4)).then(() => deleteProject(project.id, project.name, actor)),
      ]);
      assert.notEqual(booked.ok, deleted.ok, `exactly one wins: ${JSON.stringify({ booked, deleted })}`);
      if (booked.ok) { outcomes.booked++; assert.equal(deleted.reason, "upcoming_bookings"); }
      else { outcomes.deleted++; assert.equal(booked.reason, "project_unavailable"); }
    }
    console.log("RAW race outcomes:", JSON.stringify(outcomes));
  } finally {
    await db.auditLog.deleteMany({ where: { actorId: admin.id } });
    await db.project.deleteMany({ where: { slug: { startsWith: `race-${s}` } } });
    await db.admin.delete({ where: { id: admin.id } });
  }
});

test("two projects in different timezones can't book one interviewer for the same moment", async () => {
  const s = randomUUID().slice(0, 8);
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const admin = await db.admin.create({ data: { name: "Shared", initials: "SH", email: `shared-${s}@example.test`, role: "org_owner", timezone: "Africa/Nairobi" } });
  const make = (label, timezone) => db.project.create({ data: {
    slug: `shared-${s}-${label}`, name: `Shared ${label}`, company: "Tests", description: "", durationMinutes: 30, availabilityPeriodDays: 30,
    dailyStart: "00:00", dailyEnd: "24:00", includeWeekends: true, minNoticeHours: 0, timezone, bookingDeadlineDays: 0,
    bufferMinutes: 0, maxSessionsPerAdminPerDay: 100, availabilityLockDate: new Date(Date.now() + 90 * 86400000),
    brandingLogoInitial: "S", brandingPrimaryColor: "#111111", brandingSenderName: "T", status: "active",
    admins: { create: [{ adminId: admin.id }] },
  } });
  try {
    for (const n of [5, 6]) assert.equal((await setAdminRangesForDate(admin.id, day(n), [{ startTime: "0:00", endTime: "24:00" }])).ok, true);
    const utc = await make("utc", "UTC");
    const tokyo = await make("tokyo", "Asia/Tokyo");
    // 16:00 UTC is 1:00 the next day in Tokyo, and so on.
    for (let i = 0; i < 4; i++) {
      const book = (project, dateKey, time) => createBooking({ projectId: project.id, dateKey, time, participantName: "P", participantEmail: `${project.slug}-${i}@example.test` });
      const results = await Promise.all([book(utc, day(5), `${16 + i}:00`), book(tokyo, day(6), `${1 + i}:00`)]);
      assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    }
  } finally {
    await db.project.deleteMany({ where: { slug: { startsWith: `shared-${s}` } } });
    await db.admin.delete({ where: { id: admin.id } });
  }
});
