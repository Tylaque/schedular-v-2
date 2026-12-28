const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { test, before, beforeEach, after } = require("node:test");
const { s, db, day, graph, runtime, person, makeProject, until, quiet, cleanUp } = require("./fake-graph.cjs");
const { createBooking, cancelBooking, rescheduleBookingTime, reassignBookingAdmin } = require("../lib/data/bookings.ts");
const { offboardAdminFromProject } = require("../lib/data/offboarding.ts");
const { updateProject } = require("../lib/data/projects.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const ManagePage = require("../app/manage/[bookingId]/page.tsx").default;
const { signManageToken } = require("../lib/manage-token.ts");

let owner, ann, ben, project;
before(async () => {
  owner = await person("Olive Owner", { microsoft: true, role: "super_admin" });
  ann = await person("Ann First");
  ben = await person("Ben Second");
  project = await makeProject(owner, [ann]);
  const link = '<div><p>Hi</p><p><a href="{{manage_booking_link}}">Manage</a></p><p>Thanks</p></div>';
  const confirm = '<div>{{#unless no_meeting_link}}<p><a href="{{meeting_link}}">Join</a></p>{{/unless no_meeting_link}}</div>';
  const rows = [["booking_confirmation", "participant", confirm], ["booking_confirmation", "admin", confirm], ["booking_confirmation", "super_admin", confirm],
    ["reschedule_notice", "participant", link], ["cancellation_notice", "participant", link], ["reminder", "participant", '<a href="{{meeting_link}}">Join</a>']];
  for (const [category, audience, bodyHtml] of rows) await db.emailTemplate.create({ data: { category, audience, projectId: project.id, subject: `${category}`, bodyHtml } });
});
beforeEach(() => Object.assign(graph, { refuse: null, before: null, hideLinkOnce: false }));
after(async () => { await cleanUp(); await db.$disconnect(); });

let hour = 0;
let guest;
async function book() {
  guest = `pat${++hour}-${s}@example.test`;
  const result = await createBooking({ projectId: project.id, dateKey: day(5), time: `${hour}:00`, participantName: "Pat", participantEmail: guest });
  assert.equal(result.ok, true);
  return db.booking.findUnique({ where: { id: result.booking.id } });
}
const row = (id) => db.booking.findUnique({ where: { id } });
const html = (url) => url.replace(/&/g, "&amp;");
const emails = (subject, to = guest) => runtime.emailSends.filter((m) => m.subject === subject && m.to === to);
const invited = (event) => event.attendees.map((a) => a.emailAddress.address).sort();
const alerts = (id) => db.notificationLog.findMany({ where: { dedupKey: { contains: id } } });
async function pageLink(id) {
  const token = signManageToken(id, guest);
  const page = await ManagePage({ params: Promise.resolve({ bookingId: id }), searchParams: Promise.resolve({ token }) });
  return page.props.booking.teamsJoinUrl;
}

/** Turns a booking into one made before this change: a second Teams meeting, whose link was the one people were given. */
async function makeOld(booking, savedLink = "separate") {
  const id = `old-meeting-${booking.id}`;
  const link = `https://teams.example/${id}`;
  graph.meetings.set(id, { id, who: graph.events.get(booking.calendarEventId)?.who, joinWebUrl: link });
  await db.booking.update({ where: { id: booking.id }, data: { teamsMeetingId: id, ...(savedLink === "separate" ? { teamsJoinUrl: link } : savedLink === "none" ? { teamsJoinUrl: null } : {}) } });
  return { ...(await row(booking.id)), oldLink: link };
}

/** The point of it all: one live meeting, and the page, the emails and the invite all lead to it. */
async function assertOneLink(id, email, { interviewer = ann } = {}) {
  const saved = await row(id);
  const event = graph.events.get(saved.calendarEventId);
  assert.ok(event, "the invite exists");
  assert.equal(saved.teamsJoinUrl, event.onlineMeeting.joinUrl, "saved link is the invite's");
  assert.equal(await pageLink(id), event.onlineMeeting.joinUrl, "booking page");
  await until(() => emails(email).some((m) => m.html.includes(html(event.onlineMeeting.joinUrl))), `${email} with the invite's link`);
  assert.deepEqual(invited(event), [guest, interviewer.email].sort());
  assert.equal(event.start.dateTime.slice(0, 10), saved.dateKey);
  assert.equal(saved.teamsMeetingId, null, "no separate meeting is recorded");
  assert.ok(![...graph.meetings.keys()].some((k) => k.startsWith("old-meeting")), "the separate meeting is gone");
  return event;
}

test("booking makes one invite; its link is on the page and in the emails, reminders included", async () => {
  const booking = await book();
  assert.equal(graph.meetings.size, 0);
  assert.equal(graph.events.size, 1);
  await assertOneLink(booking.id, "booking_confirmation");
  const soon = new Date(Date.now() + 3600000);
  await db.booking.update({ where: { id: booking.id }, data: { dateKey: soon.toISOString().slice(0, 10), time: `${soon.getUTCHours()}:${String(soon.getUTCMinutes()).padStart(2, "0")}` } });
  await sendReminders();
  assert.ok(emails("reminder")[0].html.includes(html(booking.teamsJoinUrl)));
});

test("the link is asked for again if Microsoft's first reply leaves it out", async () => {
  graph.hideLinkOnce = true;
  await assertOneLink((await book()).id, "booking_confirmation");
});

test("cancelling removes the invite, and the separate meeting of an older booking", async () => {
  const booking = await makeOld(await book());
  assert.ok(await cancelBooking(booking.id));
  await until(async () => (await row(booking.id)).teamsMeetingId === null, "removal");
  assert.equal(graph.events.has(booking.calendarEventId), false);
  assert.equal(graph.meetings.has(booking.teamsMeetingId), false);
  assert.equal((await row(booking.id)).calendarEventId, null);
  assert.equal((await alerts(booking.id)).length, 0);
  assert.equal(await cancelBooking(booking.id), null, "a second cancel does nothing");
});

test("moving a session moves its invite, and only the current copy can be cancelled", async () => {
  const booking = await book();
  const count = graph.events.size;
  const moved = await rescheduleBookingTime(booking.id, day(6), "10:00", { keepSameAdminIfPossible: true });
  assert.equal(graph.events.size, count, "no second invite");
  const event = await assertOneLink(moved.newBooking.id, "reschedule_notice");
  assert.equal(event.onlineMeeting.joinUrl, booking.teamsJoinUrl, "same link as before");
  const [email] = emails("reschedule_notice");
  assert.ok(email.html.indexOf(">Join Microsoft Teams meeting<") < email.html.indexOf("Thanks"), "above the sign-off");
  assert.equal(await cancelBooking(booking.id), null);
  await quiet();
  assert.ok(graph.events.has(event.id), "the old copy can't take the invite with it");
  await cancelBooking(moved.newBooking.id);
  await until(() => !graph.events.has(event.id), "removal");
});

test("a new interviewer replaces the old one on the invite, without another email when the link is the same", async () => {
  const booking = await book();
  await until(() => emails("booking_confirmation").length === 2, "both confirmations");
  await db.projectAdmin.create({ data: { projectId: project.id, adminId: ben.id } });
  assert.equal((await reassignBookingAdmin(booking.id, ben.id)).ok, true);
  await assertOneLink(booking.id, "booking_confirmation", { interviewer: ben });
  assert.equal(emails("booking_confirmation").length, 2);
  // Removing someone from the project takes the same path.
  await offboardAdminFromProject(project.id, ben.id, [ann.id]);
  await assertOneLink(booking.id, "booking_confirmation", { interviewer: ann });
  await db.projectAdmin.deleteMany({ where: { projectId: project.id, adminId: ben.id } });
});

for (const [label, savedLink] of [["the separate meeting's link", "separate"], ["the invite's link", "invite"], ["no link", "none"]]) {
  test(`an older booking saved with ${label} has one working link after moving`, async () => {
    const old = await makeOld(await book(), savedLink);
    const moved = await rescheduleBookingTime(old.id, day(6), `${11 + hour % 10}:00`, { keepSameAdminIfPossible: true });
    assert.equal(moved.ok, true);
    await assertOneLink(moved.newBooking.id, "reschedule_notice");
  });
  test(`an older booking saved with ${label} has one working link after a new interviewer`, async () => {
    const old = await makeOld(await book(), savedLink);
    const earlier = emails("booking_confirmation").length;
    await db.projectAdmin.create({ data: { projectId: project.id, adminId: ben.id } });
    assert.equal((await reassignBookingAdmin(old.id, ben.id)).ok, true);
    await assertOneLink(old.id, "booking_confirmation", { interviewer: ben });
    const extra = savedLink === "invite" ? 0 : 1;
    assert.equal(emails("booking_confirmation").length, earlier + extra, "told only if their link changed");
    assert.equal(emails("booking_confirmation", ben.email).filter((m) => m.html.includes(html((graph.events.get(old.calendarEventId)).onlineMeeting.joinUrl))).length, extra);
    await db.projectAdmin.deleteMany({ where: { projectId: project.id, adminId: ben.id } });
  });
}

test("an older booking with a separate meeting but no invite is given an invite", async () => {
  const booking = await book();
  graph.events.delete(booking.calendarEventId);
  graph.meetings.set("old-meeting-x", { id: "old-meeting-x", who: `olive-owner-${s}` });
  await db.booking.update({ where: { id: booking.id }, data: { calendarEventId: null, teamsMeetingId: "old-meeting-x", teamsJoinUrl: "https://teams.example/old-meeting-x" } });
  const moved = await rescheduleBookingTime(booking.id, day(6), "22:00", { keepSameAdminIfPossible: true });
  await assertOneLink(moved.newBooking.id, "reschedule_notice");
});

test("an older booking keeps the link people have if Microsoft refuses the change", async () => {
  const old = await makeOld(await book());
  graph.refuse = (method) => method === "PATCH";
  const moved = await rescheduleBookingTime(old.id, day(7), "10:00", { keepSameAdminIfPossible: true });
  const saved = await row(moved.newBooking.id);
  assert.equal(saved.teamsJoinUrl, old.oldLink);
  assert.ok(graph.meetings.has(old.teamsMeetingId), "its meeting is not removed");
  await until(async () => (await alerts(saved.id)).length === 1, "owner alert");
  graph.refuse = null;
  graph.meetings.delete(old.teamsMeetingId);
});

test("the owner is told when an invite can't be removed, and the booking still records it", async () => {
  const booking = await book();
  graph.refuse = (method) => method === "DELETE";
  await cancelBooking(booking.id);
  const [alert] = await until(async () => { const a = await alerts(booking.id); return a.length && a; }, "owner alert");
  assert.equal(alert.recipientEmail, owner.email);
  assert.match(alert.renderedBody, /please delete it from the project owner/);
  assert.equal((await row(booking.id)).calendarEventId, booking.calendarEventId);
});

test("a session cancelled or moved while Microsoft is still replying leaves nothing behind", async () => {
  for (const action of ["cancel", "move"]) {
    const count = graph.events.size;
    guest = `race-${action}-${s}@example.test`;
    let done;
    graph.before = async (method) => {
      if (method !== "POST" || done) return;
      done = true;
      const { id } = await db.booking.findFirst({ where: { participantEmail: guest } });
      if (action === "cancel") await cancelBooking(id);
      else assert.equal((await rescheduleBookingTime(id, day(7), "15:00", { keepSameAdminIfPossible: true })).ok, true);
    };
    await createBooking({ projectId: project.id, dateKey: day(7), time: "14:00", participantName: "Pat", participantEmail: guest });
    graph.before = null;
    await quiet();
    const live = await db.booking.findFirst({ where: { participantEmail: guest, status: "confirmed" } });
    assert.equal(graph.events.size, count + (live ? 1 : 0), action);
    if (action === "move") {
      assert.equal(graph.events.get(live.calendarEventId).start.dateTime.slice(11, 16), "15:00");
      assert.equal(await pageLink(live.id), graph.events.get(live.calendarEventId).onlineMeeting.joinUrl);
    }
  }
});

test("invites are still found after the project changes owner", async () => {
  const newOwner = await person("Nora New", { microsoft: true, role: "super_admin" });
  const booking = await book();
  const second = await book();
  const p = await db.project.findUnique({ where: { id: project.id } });
  await updateProject(p.slug, { ...p, branding: { logoInitial: "T", primaryColor: "#111111", senderName: "Tests" }, adminIds: [ann.id], ownerId: newOwner.id });
  await until(() => db.auditLog.findFirst({ where: { projectId: project.id, action: "project_updated" } }), "history");
  const count = graph.events.size;
  const moved = await rescheduleBookingTime(booking.id, day(8), "10:00", { keepSameAdminIfPossible: true });
  assert.equal(moved.ok, true);
  assert.equal(graph.events.size, count, "moved, not duplicated");
  assert.equal((await row(moved.newBooking.id)).calendarEventId, booking.calendarEventId);
  await cancelBooking(second.id);
  await until(() => !graph.events.has(second.calendarEventId), "removal from the earlier owner's calendar");
});

test("the leftover invites list finds only invites that were left behind, and changes nothing", async () => {
  const make = (data) => db.booking.create({ data: { projectId: project.id, adminId: ann.id, participantEmail: "x@example.test", dateKey: day(5), time: "9:30", meetingPlatform: "teams", ...data } });
  await make({ participantName: "Left Behind", status: "cancelled", calendarEventId: "left-1" });
  await make({ participantName: "Long Ago", status: "cancelled", calendarEventId: "left-2", dateKey: "2020-01-01" });
  await make({ participantName: "Old Copy", status: "cancelled", calendarEventId: "shared-1" });
  await make({ participantName: "New Copy", status: "confirmed", calendarEventId: "shared-1" });
  await make({ participantName: "Removed", status: "cancelled" });
  const before = await db.booking.findMany({ orderBy: { id: "asc" } });
  const run = (...args) => execFileSync(process.execPath, ["scripts/list-leftover-invites.cjs", ...args], { encoding: "utf8", timeout: 20000 });
  const upcoming = run();
  assert.match(upcoming, /Left Behind/);
  assert.doesNotMatch(upcoming, /Long Ago|Old Copy|New Copy|Removed/);
  assert.match(run("--all"), /Long Ago/);
  assert.deepEqual(await db.booking.findMany({ orderBy: { id: "asc" } }), before);
});
