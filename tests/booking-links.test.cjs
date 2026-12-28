const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, before, after } = require("node:test");
process.env.AUTH_SECRET ??= "booking-links-test-secret";
process.env.RESEND_API_KEY = "booking-links-test-key";
process.env.NEXT_PUBLIC_BASE_URL = "https://app.example.test";
// No Zoom or Microsoft set up, so every meeting attempt ends in an owner alert.
for (const key of ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"]) delete process.env[key];

globalThis.React = require("react"); // Next.js supplies this when it compiles pages
const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const { createBooking, cancelBooking, rescheduleBookingTime } = require("../lib/data/bookings.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const { sendParticipantInvitation } = require("../lib/data/participants.ts");
const { offerNextWaitlistEntry } = require("../lib/data/waitlist.ts");
const { inviteAssociate } = require("../lib/data/admins.ts");
const { setAdminRangesForDate } = require("../lib/data/availability-ranges.ts");
const ProjectUnavailable = require("../components/ProjectUnavailable.tsx").default;
const BookPage = require("../app/book/[project]/page.tsx").default;
const ManagePage = require("../app/manage/[bookingId]/page.tsx").default;
const ManageBooking = require("../app/manage/[bookingId]/ManageBooking.tsx").default;
const PersonalBookPage = require("../app/book/[project]/p/[participantId]/page.tsx").default;

const BASE = process.env.NEXT_PUBLIC_BASE_URL;
const s = randomUUID().slice(0, 8);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const params = (value) => ({ params: Promise.resolve(value) });
const projectIds = [];
const realFetch = globalThis.fetch;
let owner;
let host;

async function makeProject(label, extra = {}) {
  const project = await db.project.create({ data: {
    slug: `links-${label}-${s}`, name: `Links ${label}`, company: "Tests", description: "",
    durationMinutes: 30, availabilityPeriodDays: 30, dailyStart: "00:00", dailyEnd: "23:30", includeWeekends: true,
    minNoticeHours: 0, timezone: "UTC", bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 50,
    status: "active", availabilityLockDate: new Date(Date.now() + 90 * 86400000), brandingLogoInitial: "L",
    brandingPrimaryColor: "#111111", brandingSenderName: "Tests", ownerId: owner.id,
    admins: { create: [{ adminId: host.id }] }, ...extra,
  } });
  projectIds.push(project.id);
  // One template for each email that can carry the booking link, naming itself in the subject.
  const templates = [
    ["booking_confirmation", "participant"], ["booking_confirmation", "admin"], ["booking_confirmation", "super_admin"],
    ...["reminder", "reschedule_notice", "cancellation_notice", "waitlist_offer", "participant_invitation"].map((c) => [c, "participant"]),
    ["admin_invitation", "admin"], ["zoom_fallback_to_teams", "super_admin"], ["zoom_pool_full_no_fallback", "super_admin"],
  ];
  for (const [category, audience] of templates) {
    await db.emailTemplate.create({ data: { category, audience, projectId: project.id, subject: `${category}/${audience}`, bodyHtml: '<a href="{{booking_link}}">Book</a> <a href="{{manage_booking_link}}">View</a>' } });
  }
  return project;
}

/** Runs something that sends email and returns { subject: link in the email }. */
async function linksFrom(action, expected, count = expected.length) {
  const from = runtime.emailSends.length;
  const value = await action();
  const mine = () => runtime.emailSends.slice(from).filter((m) => /\/(participant|admin|super_admin)$/.test(m.subject));
  // Cancelling and rescheduling send to three people in the background.
  for (let i = 0; i < 100 && mine().length < count; i++) await new Promise((r) => setTimeout(r, 50));
  const links = {};
  for (const m of mine()) {
    const link = (m.html.match(/href="([^"]+)"/) ?? [])[1];
    assert.equal(links[m.subject] ?? link, link, "every copy has the same link");
    links[m.subject] = link;
  }
  assert.ok(mine().length >= count, `${mine().length} of ${count} emails`);
  assert.deepEqual(Object.keys(links).sort(), [...expected].sort());
  return { links, value };
}

before(async () => {
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  owner = await db.admin.create({ data: { name: "Links Owner", initials: "LO", email: `links-owner-${s}@example.test`, role: "super_admin" } });
  host = await db.admin.create({ data: { name: "Links Host", initials: "LH", email: `links-host-${s}@example.test`, role: "admin", passwordHash: "x" } });
  for (const n of [5, 6]) await setAdminRangesForDate(host.id, day(n), [{ startTime: "00:00", endTime: "23:30" }]);
});
after(async () => {
  globalThis.fetch = realFetch;
  await db.auditLog.deleteMany({ where: { projectId: { in: projectIds } } });
  await db.project.deleteMany({ where: { id: { in: projectIds } } });
  await db.admin.deleteMany({ where: { id: { in: [owner.id, host.id] } } });
  await db.$disconnect();
});

const book = (project, time) => createBooking({ projectId: project.id, dateKey: day(5), time, participantName: "Pat", participantEmail: `pat-${s}@example.test` });

test("confirmations and Zoom alerts link to the booking page by its slug", async () => {
  const everyone = ["booking_confirmation/participant", "booking_confirmation/admin", "booking_confirmation/super_admin"];
  for (const [pref, alert, time] of [["auto", "zoom_fallback_to_teams/super_admin", "10:00"], ["zoom", "zoom_pool_full_no_fallback/super_admin", "11:00"]]) {
    const project = await makeProject(pref, { meetingPlatformPreference: pref });
    const { links, value } = await linksFrom(() => book(project, time), [...everyone, alert], 7);
    assert.equal(value.ok, true);
    for (const [email, link] of Object.entries(links)) assert.equal(link, `${BASE}/book/${project.slug}`, email);
    assert.equal((await BookPage(params({ project: project.slug }))).props.project.id, project.id, "the link opens");
  }
});

/** Opens the "View this session" link exactly as written in an email. */
function openManageLink(message) {
  const url = new URL(message.html.match(/href="([^"]+)"[^>]*>View</)[1].replace(/&amp;/g, "&"));
  return ManagePage({ params: Promise.resolve({ bookingId: url.pathname.split("/").pop() }), searchParams: Promise.resolve(Object.fromEntries(url.searchParams)) });
}

test("the owner's link opens the session, whether or not they also interview", async () => {
  const times = { auto: "13:00", zoom: "14:00" };
  for (const pref of ["auto", "zoom"]) {
    const project = await makeProject(`owner-${pref}`, { meetingPlatformPreference: pref });
    const from = runtime.emailSends.length;
    const result = await book(project, times[pref]);
    assert.equal(result.ok, true);
    const mine = runtime.emailSends.slice(from).filter((m) => m.to === owner.email && /super_admin$/.test(m.subject));
    assert.equal(mine.length, 3, "two confirmations and one Zoom alert");
    for (const message of mine) {
      const page = await openManageLink(message);
      assert.equal(page.type, ManageBooking, message.subject);
      assert.equal(page.props.booking.id, result.booking.id);
    }
    // Someone who stops owning the project, or is deactivated, loses the link.
    await db.admin.update({ where: { id: owner.id }, data: { isActive: false } });
    await assert.rejects(openManageLink(mine[0]), /NEXT_NOT_FOUND/);
    await db.admin.update({ where: { id: owner.id }, data: { isActive: true } });
    await db.project.update({ where: { id: project.id }, data: { ownerId: host.id } });
    await assert.rejects(openManageLink(mine[0]), /NEXT_NOT_FOUND/);
  }
});

test("reminders link to the booking page by its slug", async () => {
  const project = await makeProject("reminder", { reminderSchedules: { create: [{ hoursBefore: 1, label: "1h" }] } });
  const soon = new Date(Date.now() + 3600000);
  await db.booking.create({ data: { projectId: project.id, adminId: host.id, participantName: "Pat", participantEmail: `rem-${s}@example.test`, dateKey: soon.toISOString().slice(0, 10), time: `${soon.getUTCHours()}:${String(soon.getUTCMinutes()).padStart(2, "0")}` } });
  const { links } = await linksFrom(sendReminders, ["reminder/participant"]);
  assert.equal(links["reminder/participant"], `${BASE}/book/${project.slug}`);
});

test("the other emails link to the right page", async () => {
  const project = await makeProject("others");
  const booking = await db.booking.create({ data: { projectId: project.id, adminId: host.id, participantName: "Pat", participantEmail: `move-${s}@example.test`, dateKey: day(5), time: "12:00" } });

  const moved = await linksFrom(() => rescheduleBookingTime(booking.id, day(6), "13:00"), ["reschedule_notice/participant"], 3);
  assert.equal(moved.value.ok, true);
  const newId = moved.value.newBooking.id;
  assert.equal(moved.links["reschedule_notice/participant"], `${BASE}/manage/${newId}`);

  const cancelled = await linksFrom(() => cancelBooking(newId), ["cancellation_notice/participant"], 3);
  assert.equal(cancelled.links["cancellation_notice/participant"], `${BASE}/book/${project.slug}`, "\"Book a new time\" opens the booking page");

  const person = await db.participant.create({ data: { projectId: project.id, name: "Ivy", email: `ivy-${s}@example.test` } });
  const invited = await linksFrom(() => sendParticipantInvitation(person.id), ["participant_invitation/participant"]);
  assert.equal(invited.links["participant_invitation/participant"], `${BASE}/book/${project.slug}/p/${person.id}`);
  assert.equal((await PersonalBookPage(params({ project: project.slug, participantId: person.id }))).props.participantId, person.id);

  const entry = await db.waitlistEntry.create({ data: { projectId: project.id, name: "Wes", email: `wes-${s}@example.test`, status: "waiting" } });
  const offered = await linksFrom(() => offerNextWaitlistEntry(project.id, day(6), "15:00"), ["waitlist_offer/participant"]);
  assert.ok(offered.links["waitlist_offer/participant"].startsWith(`${BASE}/waitlist/claim/${entry.id}?token=`));

  const added = await linksFrom(() => inviteAssociate({ name: host.name, email: host.email, projectId: project.id }), ["admin_invitation/admin"]);
  assert.equal(added.links["admin_invitation/admin"], `${BASE}/auth/signin`);
});

test("links in emails already sent, which use the project's id, go to the right page", async () => {
  const project = await makeProject("old");
  await assert.rejects(BookPage(params({ project: project.id })), new RegExp(`NEXT_REDIRECT:/book/${project.slug}$`));
  await assert.rejects(PersonalBookPage(params({ project: project.id, participantId: "p1" })), new RegExp(`NEXT_REDIRECT:/book/${project.slug}/p/p1$`));

  await db.project.update({ where: { id: project.id }, data: { status: "paused" } });
  await assert.rejects(BookPage(params({ project: project.id })), /NEXT_REDIRECT/);
  const paused = await BookPage(params({ project: project.slug }));
  assert.equal(paused.type, ProjectUnavailable);
  assert.equal(paused.props.notTakingBookings, true);

  await db.project.update({ where: { id: project.id }, data: { deletedAt: new Date() } });
  for (const link of [project.id, project.slug]) {
    const page = await BookPage(params({ project: link }));
    assert.equal(page.type, ProjectUnavailable, "a deleted project says so");
  }
  await assert.rejects(BookPage(params({ project: "no-such-project" })), /NEXT_NOT_FOUND/);
  await assert.rejects(PersonalBookPage(params({ project: "no-such-project", participantId: "p1" })), /NEXT_NOT_FOUND/);
});
