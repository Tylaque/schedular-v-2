const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, before, after } = require("node:test");
process.env.AZURE_AD_TENANT_ID ??= "9f6e83db-7a61-4c31-a5d8-1df830f649bf";
process.env.AUTH_SECRET ??= "project-deletion-test-secret";
process.env.RESEND_API_KEY = "project-deletion-test-key";

const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const actions = require("../lib/actions.ts");
const manage = require("../app/manage/[bookingId]/actions.ts");
const { listProjects, listProjectsForAdmin, getProjectBySlug } = require("../lib/data/projects.ts");
const { getSuperAdminStats, getProjectProgress, getCalendarEvents, getAdminDashboardData } = require("../lib/data/dashboard.ts");
const { getProjectHealthMetrics, getBookingVolumeTrend, getAdminUtilizationChart } = require("../lib/data/analytics.ts");
const { generateReport } = require("../lib/data/reports.ts");
const { listFlaggedBookings, countFlaggedBookings } = require("../lib/data/needs-attention.ts");
const { listTeamMembers } = require("../lib/data/team.ts");
const { getConsolidatedAvailability } = require("../lib/data/availability.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const { offerNextWaitlistEntry, expireStaleOffers } = require("../lib/data/waitlist.ts");
const { sendParticipantInvitation, sendParticipantInvitationsForProject } = require("../lib/data/participants.ts");
const { listDeletedProjects, lockLiveProject, restoreProject } = require("../lib/data/project-deletion.ts");
const { signManageToken } = require("../lib/manage-token.ts");
const { projectNameMatches } = require("../lib/project-name-match.ts");
const { DEMO_SLUG } = require("../lib/demo.ts");

const s = randomUUID().slice(0, 8);
const DAY = 86400000;
const at = (ms) => {
  const iso = new Date(Date.now() + ms).toISOString();
  return { dateKey: iso.slice(0, 10), time: iso.slice(11, 16) };
};
const people = {};
const projectIds = [];

const signIn = (admin) => {
  runtime.session = admin ? { user: { id: admin.id, name: admin.name, email: admin.email, role: admin.role }, expires: new Date(Date.now() + 60_000).toISOString() } : null;
};
async function makeProject(name, extra = {}) {
  const project = await db.project.create({ data: {
    slug: `del-${name.toLowerCase().replace(/\W+/g, "-")}-${s}`, name: `${name} ${s}`, company: "Tests", description: "",
    durationMinutes: 60, availabilityPeriodDays: 30, dailyStart: "00:00", dailyEnd: "23:00", includeWeekends: true,
    minNoticeHours: 0, timezone: "UTC", bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 10,
    status: "active", availabilityLockDate: new Date(Date.now() + 90 * DAY), brandingLogoInitial: "D",
    brandingPrimaryColor: "#111111", brandingSenderName: "Tests", ownerId: people.super.id,
    admins: { create: [{ adminId: people.admin.id }] }, ...extra,
  } });
  projectIds.push(project.id);
  return project;
}
const book = (projectId, when, extra = {}) => db.booking.create({ data: {
  projectId, adminId: people.admin.id, participantName: "Pat", participantEmail: `pat-${s}@example.test`, ...when, ...extra,
} });

before(async () => {
  for (const [key, role] of [["owner", "org_owner"], ["super", "super_admin"], ["admin", "admin"]]) {
    people[key] = await db.admin.create({ data: { name: `Del ${key} ${s}`, initials: "DL", email: `del-${key}-${s}@example.test`, role, accountType: "organizational" } });
  }
});
after(async () => {
  runtime.session = null;
  await db.auditLog.deleteMany({ where: { projectId: { in: projectIds } } });
  await db.project.deleteMany({ where: { id: { in: projectIds } } });
  await db.admin.deleteMany({ where: { id: { in: Object.values(people).map((p) => p.id) } } });
  await db.$disconnect();
});

test("typed names ignore spacing and curly quotes but not wrong words or letter case", () => {
  assert.equal(projectNameMatches("  Sam’s  project ", "Sam's project"), true);
  assert.equal(projectNameMatches("sam's project", "Sam's project"), false);
  assert.equal(projectNameMatches("", "Sam's project"), false);
});

test("only the org owner can preview, delete or restore, checked on the server", async () => {
  const project = await makeProject("Roles");
  for (const who of [null, people.admin, people.super]) {
    signIn(who);
    for (const result of [
      await actions.previewProjectDeletionAction(project.id),
      await actions.deleteProjectAction(project.id, project.name),
      await actions.restoreProjectAction(project.id),
    ]) assert.deepEqual(result, { ok: false, reason: "unauthorized" });
  }
  // A session that still claims org_owner is not trusted: the database role is.
  signIn({ ...people.super, role: "org_owner" });
  assert.deepEqual(await actions.deleteProjectAction(project.id, project.name), { ok: false, reason: "unauthorized" });
  assert.equal((await db.project.findUnique({ where: { id: project.id } })).deletedAt, null);
});

test("a wrong name, the demo project and upcoming bookings all block deletion", async () => {
  signIn(people.owner);
  const project = await makeProject("Blocked");
  for (const typed of ["", "Blocked", undefined]) {
    assert.deepEqual(await actions.deleteProjectAction(project.id, typed), { ok: false, reason: "name_mismatch" });
  }
  const future = await book(project.id, at(2 * DAY));
  const inProgress = await book(project.id, at(-30 * 60000));
  await book(project.id, at(-2 * 3600000));
  await book(project.id, at(3 * DAY), { status: "cancelled" });
  assert.deepEqual(await actions.previewProjectDeletionAction(project.id), { ok: false, reason: "upcoming_bookings", upcoming: 2 });
  assert.deepEqual(await actions.deleteProjectAction(project.id, project.name), { ok: false, reason: "upcoming_bookings", upcoming: 2 });
  await db.booking.update({ where: { id: future.id }, data: { status: "cancelled" } });
  assert.equal((await actions.deleteProjectAction(project.id, project.name)).upcoming, 1, "a session in progress still counts");
  await db.booking.update({ where: { id: inProgress.id }, data: { status: "completed" } });
  assert.deepEqual(await actions.deleteProjectAction(project.id, project.name), { ok: true });
  assert.deepEqual(await actions.deleteProjectAction(project.id, project.name), { ok: false, reason: "not_found" });

  const demo = await db.project.findUnique({ where: { slug: DEMO_SLUG } });
  if (demo) assert.deepEqual(await actions.deleteProjectAction(demo.id, demo.name), { ok: false, reason: "demo_project" });
});

test("upcoming bookings are worked out in the project's own timezone", async () => {
  signIn(people.owner);
  const project = await makeProject("Zone", { timezone: "Pacific/Kiritimati" }); // UTC+14
  // Wall-clock time two hours ahead in UTC is already 12 hours ago in Kiritimati.
  await book(project.id, at(2 * 3600000));
  assert.deepEqual(await actions.previewProjectDeletionAction(project.id), { ok: true });
  await book(project.id, at(15 * 3600000));
  assert.equal((await actions.previewProjectDeletionAction(project.id)).upcoming, 1);
});

test("delete hides, disables and silences a project, Reports keep it, and restore brings it all back", async () => {
  signIn(people.owner);
  const project = await makeProject("Full");
  const past = await book(project.id, { dateKey: at(-5 * DAY).dateKey, time: "10:00" }, { needsManualAttention: true, manualAttentionReason: "x" });
  await book(project.id, { dateKey: at(-6 * DAY).dateKey, time: "10:00" }, { status: "completed" });
  const participant = await db.participant.create({ data: { projectId: project.id, name: "Inv", email: `inv-${s}@example.test` } });
  const template = await db.emailTemplate.create({ data: { category: "participant_invitation", audience: "participant", projectId: project.id, subject: "Hi", bodyHtml: "<p>Hi</p>" } });
  for (const category of ["waitlist_offer", "reminder", "verification_pin"]) {
    await db.emailTemplate.create({ data: { category, audience: "participant", projectId: project.id, subject: category, bodyHtml: "<p>Hi</p>" } });
  }
  const mine = (sends) => sends.filter((m) => String(m.to).includes(s));
  const sent = async (fn) => {
    const start = runtime.emailSends.length;
    let error = null;
    const value = await fn().catch((e) => { error = e; });
    const messages = mine(runtime.emailSends.slice(start));
    return { count: messages.length, value, error, to: messages.map((m) => String(m.to)) };
  };
  const wait = (name) => db.waitlistEntry.create({ data: { projectId: project.id, name, email: `${name}-${s}@example.test`, status: "waiting" } });
  await wait("first");

  // Controls: every one of these really does send while the project is live.
  assert.equal((await sent(() => sendParticipantInvitation(participant.id))).count, 1);
  assert.equal((await sent(() => actions.sendInvitesNowAction(project.id))).count, 1);
  assert.equal((await sent(() => offerNextWaitlistEntry(project.id, at(4 * DAY).dateKey, "10:00"))).count, 1);
  assert.equal((await sent(() => manage.requestManagePin(past.id, past.participantEmail))).count, 1);

  const range = { fromDate: at(-30 * DAY).dateKey, toDate: at(DAY).dateKey };
  const reports = async () => ({
    bookings: (await generateReport("bookings-summary")).filter((r) => r.projectName.includes(`Full ${s}`)),
    progress: (await generateReport("project-progress")).filter((r) => r.projectName.includes(`Full ${s}`)),
    people: (await generateReport("participant-activity")).filter((r) => r.projectName.includes(`Full ${s}`)),
    templates: (await generateReport("template-usage")).filter((r) => r.projectName.includes(`Full ${s}`)),
    utilization: (await generateReport("admin-utilization")).filter((r) => r.projectName.includes(`Full ${s}`)),
    health: (await getProjectHealthMetrics(range)).filter((r) => r.projectId === project.id),
    volume: await getBookingVolumeTrend({ ...range, granularity: "month" }),
    chart: await getAdminUtilizationChart({}),
  });
  const strip = (r) => JSON.parse(JSON.stringify(r).replaceAll(" (deleted)", ""));
  const reportsBefore = await reports();
  const statsBefore = await getSuperAdminStats();
  const flaggedBefore = await countFlaggedBookings();
  assert.equal(reportsBefore.bookings.length, 1);

  assert.deepEqual(await actions.deleteProjectAction(project.id, project.name), { ok: true });

  const lock = (id) => db.$transaction((tx) => lockLiveProject(tx, id));
  assert.deepEqual([await lock(project.id), await lock("missing")], [false, false]);

  // Hidden
  for (const list of [await listProjects(), await listProjects(people.super.id), await listProjectsForAdmin(people.admin.id)]) {
    assert.equal(list.some((p) => p.id === project.id), false);
  }
  assert.equal(await getProjectBySlug(project.slug), null);
  assert.equal((await getSuperAdminStats()).totalProjects, statsBefore.totalProjects - 1);
  assert.equal((await getProjectProgress()).some((p) => p.projectId === project.id), false);
  assert.equal((await getCalendarEvents({ from: new Date(Date.now() - 30 * DAY), to: new Date(), projectId: project.id })).length, 0);
  assert.equal((await getAdminDashboardData(people.admin.id)).sessions.some((b) => b.projectName === project.name), false);
  assert.equal(await countFlaggedBookings(), flaggedBefore - 1);
  assert.equal((await listFlaggedBookings()).some((b) => b.id === past.id), false);
  const member = (await listTeamMembers()).find((m) => m.id === people.admin.id);
  assert.equal(member.assignedProjectNames.includes(project.name), false);

  // Reports: same figures, only the name changes
  const reportsDeleted = await reports();
  for (const key of ["bookings", "progress", "people", "templates", "utilization", "health"]) {
    assert.ok(reportsDeleted[key].length > 0 && reportsDeleted[key].every((r) => r.projectName === `${project.name} (deleted)`), key);
  }
  assert.deepEqual(strip(reportsDeleted), strip(reportsBefore));

  // Links and actions refuse
  assert.deepEqual(await getConsolidatedAvailability(project.id), {});
  const attempt = { projectId: project.id, ...at(4 * DAY), participantName: "Pat", participantEmail: `new-${s}@example.test` };
  assert.deepEqual(await actions.confirmBookingAction(attempt), { ok: false, reason: "project_unavailable" });
  assert.deepEqual(await actions.joinWaitlistAction({ projectId: project.id, name: "W", email: `w-${s}@example.test` }), { ok: false, reason: "project_unavailable" });
  const token = signManageToken(past.id, past.participantEmail);
  await assert.rejects(manage.participantCancelAction(past.id, token), /Booking not found/);
  assert.equal((await manage.participantRescheduleAction(past.id, at(4 * DAY).dateKey, "10:00", token)).ok, false);
  assert.equal((await manage.verifyManagePin(past.id, past.participantEmail, "000000")).verified, false);
  assert.equal((await actions.addParticipantAction(project.id, "N", `n-${s}@example.test`)).ok, false);
  await assert.rejects(actions.cancelBookingAction(past.id), /Forbidden/);
  await assert.rejects(actions.sendTestAction(template.id, `t-${s}@example.test`), /Forbidden/);

  // Silent
  await wait("second");
  await db.booking.create({ data: { projectId: project.id, adminId: people.admin.id, participantName: "Rem", participantEmail: `rem-${s}@example.test`, ...at(DAY) } });
  assert.equal((await sent(() => sendParticipantInvitation(participant.id))).count, 0);
  assert.equal((await sent(() => sendParticipantInvitationsForProject(project.id))).count, 0);
  assert.equal((await sent(() => offerNextWaitlistEntry(project.id, at(4 * DAY).dateKey, "10:00"))).count, 0);
  assert.equal((await sent(() => expireStaleOffers())).count, 0);
  assert.equal((await sent(() => manage.requestManagePin(past.id, past.participantEmail))).count, 0);
  // Other live test projects may be due a reminder, so look for this project's recipient.
  const reminded = async () => (await sent(() => sendReminders())).to.filter((to) => to === `rem-${s}@example.test`).length;
  assert.equal(await reminded(), 0);

  // Kept
  assert.equal(await db.booking.count({ where: { projectId: project.id } }), 3);
  assert.equal(await db.participant.count({ where: { projectId: project.id } }), 1);
  assert.equal(await db.emailTemplate.count({ where: { projectId: project.id } }), 4);
  const offers = await db.waitlistEntry.findMany({ where: { projectId: project.id } });
  assert.ok(offers.length === 2 && offers.every((w) => w.status === "waiting"), "open offers go back to waiting");
  const listed = (await listDeletedProjects()).find((p) => p.id === project.id);
  assert.equal(listed.deletedByName, people.owner.name);

  // Restore: same status, nothing sent, everything works again
  const restore = await sent(() => actions.restoreProjectAction(project.id));
  assert.deepEqual([restore.value, restore.count], [{ ok: true }, 0]);
  assert.deepEqual(await restoreProject(project.id, { id: people.owner.id, label: "x" }), { ok: false, reason: "not_found" });
  assert.equal(await lock(project.id), true, "a live project can be booked");
  const back = await getProjectBySlug(project.slug);
  assert.equal(back.status, "active");
  assert.equal((await listProjects()).some((p) => p.id === project.id), true);
  assert.equal(await reminded(), 1, "the same reminder that stayed silent now sends");
  assert.equal((await sent(() => sendParticipantInvitation(participant.id))).count, 1);
  const log = await db.auditLog.findMany({ where: { projectId: project.id, action: { in: ["project_deleted", "project_restored"] } }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(log.map((l) => [l.action, l.actorId]), [["project_deleted", people.owner.id], ["project_restored", people.owner.id]]);
});
