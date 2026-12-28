const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, before, after } = require("node:test");
process.env.AZURE_AD_TENANT_ID ??= "9f6e83db-7a61-4c31-a5d8-1df830f649bf";
process.env.AUTH_SECRET ??= "inactive-project-test-secret";
process.env.RESEND_API_KEY = "inactive-project-test-key";

globalThis.React = require("react"); // Next.js supplies this when it compiles pages
const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const actions = require("../lib/actions.ts");
const manage = require("../app/manage/[bookingId]/actions.ts");
const { offerNextWaitlistEntry } = require("../lib/data/waitlist.ts");
const { setAdminRangesForDate } = require("../lib/data/availability-ranges.ts");
const { signManageAdminToken, signManageToken, verifyManageToken } = require("../lib/manage-token.ts");
const { signWaitlistClaimToken } = require("../lib/waitlist-claim-token.ts");
const { DEMO_SLUG, ensureDemoBaseline } = require("../lib/demo.ts");
const ProjectUnavailable = require("../components/ProjectUnavailable.tsx").default;
const BookPage = require("../app/book/[project]/page.tsx").default;
const PersonalBookPage = require("../app/book/[project]/p/[participantId]/page.tsx").default;
const ClaimPage = require("../app/waitlist/claim/[entryId]/page.tsx").default;
const ManagePage = require("../app/manage/[bookingId]/page.tsx").default;

const INACTIVE = ["draft", "paused", "closed", "archived"];
const REFUSED = { ok: false, reason: "project_not_accepting" };
const s = randomUUID().slice(0, 8);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const projectIds = [];
let admin;
let ip = 0;
const freshIp = () => { runtime.headerValues = { "x-forwarded-for": `10.77.0.${++ip}` }; };
const p = (value) => Promise.resolve(value);
const blocked = (page) => page.type === ProjectUnavailable && page.props.notTakingBookings === true;

async function makeProject(status, label = status) {
  const project = await db.project.create({ data: {
    slug: `inactive-${label}-${s}`, name: `Inactive ${label} ${s}`, company: "Tests", description: "",
    durationMinutes: 30, availabilityPeriodDays: 30, dailyStart: "09:00", dailyEnd: "17:00", includeWeekends: true,
    minNoticeHours: 0, timezone: "UTC", bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 50,
    status, availabilityLockDate: new Date(Date.now() + 90 * 86400000), brandingLogoInitial: "I",
    brandingPrimaryColor: "#111111", brandingSenderName: "Tests", ownerId: admin.id, admins: { create: [{ adminId: admin.id }] },
  } });
  projectIds.push(project.id);
  for (const [category, audience] of [["booking_confirmation", "participant"], ["booking_confirmation", "super_admin"], ["waitlist_offer", "participant"], ["participant_invitation", "participant"], ["cancellation_notice", "participant"], ["reschedule_notice", "participant"]]) {
    await db.emailTemplate.create({ data: { category, audience, projectId: project.id, subject: category, bodyHtml: "<p>Hi</p>" } });
  }
  return project;
}
const person = (projectId, name) => db.participant.create({ data: { projectId, name, email: `${name}-${s}@example.test` } });
const attempt = (projectId, time, extra = {}) => {
  freshIp();
  return actions.confirmBookingAction({ projectId, dateKey: day(5), time, participantName: "Pat", participantEmail: `pat-${s}@example.test`, ...extra });
};

before(async () => {
  admin = await db.admin.create({ data: { name: "Inactive Owner", initials: "IO", email: `inactive-${s}@example.test`, role: "super_admin", accountType: "organizational" } });
  for (const n of [5, 6]) assert.equal((await setAdminRangesForDate(admin.id, day(n), [{ startTime: "09:00", endTime: "17:00" }])).ok, true);
  runtime.session = { user: { id: admin.id, name: admin.name, email: admin.email, role: admin.role }, expires: new Date(Date.now() + 600000).toISOString() };
});
after(async () => {
  runtime.session = null;
  await db.auditLog.deleteMany({ where: { projectId: { in: projectIds } } });
  await db.project.deleteMany({ where: { id: { in: projectIds } } });
  await db.admin.delete({ where: { id: admin.id } });
  await db.$disconnect();
});

for (const status of INACTIVE) {
  test(`a ${status} project refuses every kind of new booking but keeps the ones it has`, async () => {
    const project = await makeProject(status);
    const invited = await person(project.id, "invited");
    const expiresAt = new Date(Date.now() + 3600000);
    const offer = await db.waitlistEntry.create({ data: { projectId: project.id, name: "Offer", email: `offer-${s}@example.test`, dateKey: day(5), time: "11:00", status: "offered", offeredAt: new Date(), expiresAt } });
    const waiting = await db.waitlistEntry.create({ data: { projectId: project.id, name: "Wait", email: `wait-${s}@example.test`, status: "waiting" } });
    const booking = await db.booking.create({ data: { projectId: project.id, adminId: admin.id, participantName: "Kept", participantEmail: `kept-${s}@example.test`, dateKey: day(5), time: "15:00" } });
    const claimToken = signWaitlistClaimToken(offer.id, expiresAt);

    // Pages
    const params = p({ project: project.slug, participantId: invited.id });
    assert.ok(blocked(await BookPage({ params })), "public link");
    assert.ok(blocked(await PersonalBookPage({ params })), "invitation link");
    assert.ok(blocked(await ClaimPage({ params: p({ entryId: offer.id }), searchParams: p({ token: claimToken }) })), "waitlist link");

    // Server, as if the page had been left open
    const sends = runtime.emailSends.length;
    assert.deepEqual(await attempt(project.id, "10:00"), REFUSED);
    assert.deepEqual(await attempt(project.id, "10:00", { participantId: invited.id, participantEmail: invited.email }), REFUSED);
    assert.deepEqual(await actions.claimWaitlistOfferAction(offer.id, claimToken), REFUSED);
    freshIp();
    assert.deepEqual(await actions.joinWaitlistAction({ projectId: project.id, name: "New", email: `new-${s}@example.test` }), REFUSED);
    assert.equal(await offerNextWaitlistEntry(project.id, day(5), "10:00"), null);
    const invites = await actions.sendInvitesNowAction(project.id);
    assert.equal(invites.ok, false);
    assert.match(invites.reason, /isn't taking bookings/);
    assert.equal(runtime.emailSends.length, sends, "nothing was emailed");
    assert.equal(await db.booking.count({ where: { projectId: project.id } }), 1);
    assert.equal((await db.waitlistEntry.findUnique({ where: { id: offer.id } })).status, "offered", "the offer survives a refused claim");
    assert.equal((await db.waitlistEntry.findUnique({ where: { id: waiting.id } })).status, "waiting");
    assert.equal(await db.waitlistEntry.count({ where: { projectId: project.id } }), 2);

    // Existing bookings: view and cancel
    const token = signManageToken(booking.id, booking.participantEmail);
    const page = await ManagePage({ params: p({ bookingId: booking.id }), searchParams: p({ token }) });
    assert.equal(page.props.booking.id, booking.id);
    freshIp();
    await manage.participantCancelAction(booking.id, token);
    assert.equal((await db.booking.findUnique({ where: { id: booking.id } })).status, "cancelled");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await db.waitlistEntry.findUnique({ where: { id: waiting.id } })).status, "waiting", "the freed slot isn't offered");
  });
}

test("an active project still takes bookings, invitations and waitlist entries", async () => {
  const project = await makeProject("active");
  const invited = await person(project.id, "active-invited");
  const params = p({ project: project.slug, participantId: invited.id });
  assert.equal((await BookPage({ params })).props.project.id, project.id);
  assert.equal((await PersonalBookPage({ params })).props.participantId, invited.id);
  assert.equal((await attempt(project.id, "10:00")).ok, true);
  assert.equal((await attempt(project.id, "10:30", { participantId: invited.id, participantEmail: invited.email })).ok, true);
  freshIp();
  assert.deepEqual(await actions.joinWaitlistAction({ projectId: project.id, name: "New", email: `join-${s}@example.test` }), { ok: true });
  assert.equal((await offerNextWaitlistEntry(project.id, day(5), "12:00")).status, "offered");
  await person(project.id, "active-pending");
  assert.deepEqual(await actions.sendInvitesNowAction(project.id), { ok: true, sent: 1, failed: 0 });
});

test("an offer refused while paused can be claimed once the project is active again", async () => {
  const project = await makeProject("paused", "reopened");
  const expiresAt = new Date(Date.now() + 3600000);
  const offer = await db.waitlistEntry.create({ data: { projectId: project.id, name: "Offer", email: `again-${s}@example.test`, dateKey: day(5), time: "13:00", status: "offered", offeredAt: new Date(), expiresAt } });
  const token = signWaitlistClaimToken(offer.id, expiresAt);
  assert.deepEqual(await actions.claimWaitlistOfferAction(offer.id, token), REFUSED);
  await db.project.update({ where: { id: project.id }, data: { status: "active" } });
  assert.equal((await actions.claimWaitlistOfferAction(offer.id, token)).ok, true);
});

const move = (booking, dateKey, time, token) => { freshIp(); return manage.participantRescheduleAction(booking.id, dateKey, time, token); };
const openManage = (bookingId, token) => ManagePage({ params: p({ bookingId }), searchParams: p({ token }) });

for (const status of ["draft", "paused", "closed"]) {
  test(`participants can still move their own booking on a ${status} project`, async () => {
    const project = await makeProject(status, `move-${status}`);
    const booking = await db.booking.create({ data: { projectId: project.id, adminId: admin.id, participantName: "Mover", participantEmail: `mover-${s}@example.test`, dateKey: day(6), time: "09:00" } });
    const token = signManageToken(booking.id, booking.participantEmail);
    assert.equal((await openManage(booking.id, token)).props.canReschedule, true);
    const moved = await move(booking, day(6), "14:00", token);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.equal(verifyManageToken(moved.token).scope, "p");
    await db.booking.deleteMany({ where: { projectId: project.id } }); // frees the interviewer for the next status
  });
}

test("on an archived project only admins can move a booking, checked on the server", async () => {
  const project = await makeProject("archived", "move-archived");
  const email = `archived-${s}@example.test`;
  const booking = await db.booking.create({ data: { projectId: project.id, adminId: admin.id, participantName: "Mover", participantEmail: email, dateKey: day(6), time: "09:00" } });
  const token = signManageToken(booking.id, email);

  // Participant: sees the booking, can't move it, even when signed in as an admin elsewhere
  const page = await openManage(booking.id, token);
  assert.equal(page.props.booking.id, booking.id);
  assert.equal(page.props.canReschedule, false);
  const session = runtime.session;
  for (const who of [null, session]) {
    runtime.session = who;
    assert.deepEqual(await move(booking, day(6), "14:00", token), { ok: false, reason: "project_archived" });
  }
  // Without a session, an admin link or no link at all gets nowhere
  runtime.session = null;
  for (const t of [signManageAdminToken(booking.id, admin.email), undefined]) assert.equal((await move(booking, day(6), "14:00", t)).ok, false);
  runtime.session = session;
  const unmoved = await db.booking.findMany({ where: { projectId: project.id } });
  assert.deepEqual(unmoved.map((b) => [b.status, b.dateKey, b.time]), [["confirmed", day(6), "09:00"]]);

  // Admin: can move it, and move it again from the page they land on
  const adminToken = signManageAdminToken(booking.id, admin.email);
  assert.equal((await openManage(booking.id, adminToken)).props.canReschedule, true);
  const first = await move(booking, day(6), "14:00", adminToken);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal((await openManage(first.newBookingId, first.token)).props.canReschedule, true);
  const second = await move({ id: first.newBookingId }, day(6), "15:00", first.token);
  assert.equal(second.ok, true, JSON.stringify(second));

  // Admin bulk date change
  const shifted = await actions.commitDateShiftAction(project.id, day(6), day(6), -1);
  assert.deepEqual(shifted, { succeeded: 1, failed: [] });

  // Participant can still cancel the moved booking
  const current = await db.booking.findFirst({ where: { projectId: project.id, status: "confirmed" } });
  assert.deepEqual([current.dateKey, current.time], [day(5), "15:00"]);
  freshIp();
  await manage.participantCancelAction(current.id, signManageToken(current.id, email));
  assert.equal((await db.booking.findUnique({ where: { id: current.id } })).status, "cancelled");
});

test("the demo project still opens and takes bookings after its reset", async () => {
  const existed = await db.project.findUnique({ where: { slug: DEMO_SLUG } });
  const demo = await ensureDemoBaseline(db);
  try {
    const page = await BookPage({ params: p({ project: DEMO_SLUG }) });
    assert.equal(page.props.project.id, demo.projectId);
    const [dateKey, times] = Object.entries(page.props.availability).filter(([k, t]) => k >= day(2) && t.length).at(-1);
    freshIp();
    const result = await actions.confirmBookingAction({ projectId: demo.projectId, dateKey, time: times[0], participantName: "Visitor", participantEmail: `visitor-${s}@example.test` });
    assert.equal(result.ok, true, JSON.stringify(result));
  } finally {
    if (!existed) {
      await db.auditLog.deleteMany({ where: { projectId: demo.projectId } });
      await db.project.delete({ where: { id: demo.projectId } });
      await db.admin.deleteMany({ where: { id: { in: demo.staffIds } } });
    }
  }
});
