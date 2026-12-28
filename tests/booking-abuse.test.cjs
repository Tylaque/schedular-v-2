// The public booking page: what a typed name can do to emails, and how much one person can book.
const assert = require("node:assert/strict");
const { test, before, beforeEach, after } = require("node:test");
const { s, db, day, graph, runtime, person, makeProject, until, quiet, cleanUp } = require("./fake-graph.cjs");
const { confirmBookingAction, joinWaitlistAction, claimWaitlistOfferAction } = require("../lib/actions.ts");
const { createBooking, cancelBooking, rescheduleBookingTime, getParticipantBookingCount } = require("../lib/data/bookings.ts");
const { sendParticipantInvitation } = require("../lib/data/participants.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const { offerNextWaitlistEntry } = require("../lib/data/waitlist.ts");
const { requestManagePin } = require("../app/manage/[bookingId]/actions.ts");
const { signWaitlistClaimToken } = require("../lib/waitlist-claim-token.ts");
const { nameHasAddress, unlinkedName } = require("../lib/participant-name.ts");
const { renderTemplate } = require("../lib/template-utils.ts");
const { starterTemplate } = require("../lib/email-starters.ts");
const { EMAIL_TYPES, sampleContext } = require("../lib/email-fields.ts");
const { stripHtml } = require("../lib/html-to-text.ts");
const { __resetRateLimitsForTests } = require("../lib/rate-limit.ts");

let owner, host, project, other, zoomProject, limited;
const zoomTopics = [];
const graphFetch = globalThis.fetch;
before(async () => {
  Object.assign(process.env, { ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b", ZOOM_CLIENT_SECRET: "c" });
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes("api.zoom.us")) return graphFetch(url, init);
    if (String(url).includes("/oauth/token")) return new Response(JSON.stringify({ access_token: "z" }));
    zoomTopics.push(JSON.parse(init.body).topic);
    return new Response(JSON.stringify({ id: zoomTopics.length, join_url: "https://zoom.example/j/1" }));
  };
  owner = await person("Olive Owner", { microsoft: true, role: "super_admin" });
  host = await person("Hal Host");
  project = await makeProject(owner, [host], { sessionCapacity: 1 });
  other = await makeProject(owner, [host]);
  zoomProject = await makeProject(owner, [host], { meetingPlatformPreference: "zoom" });
  limited = await makeProject(owner, [host], { maxBookingsPerParticipant: 1 });
  await db.zoomAccount.create({ data: { label: "Pool", zoomUserId: `z-${s}`, zoomEmail: `z-${s}@example.test` } });
  const pinType = { category: "verification_pin", audiences: ["participant"] };
  for (const p of [project, other, zoomProject, limited])
    for (const type of [...EMAIL_TYPES, pinType]) for (const audience of type.audiences)
      await db.emailTemplate.create({ data: { category: type.category, audience, projectId: p.id, ...(type === pinType ? { subject: "Code for {{participant_name}}", bodyHtml: "<p>Hi {{participant_name}}, {{pin}}</p>" } : starterTemplate(type.category, audience)) } });
});
beforeEach(() => { __resetRateLimitsForTests(); runtime.session = null; runtime.headerValues = { "x-forwarded-for": "203.0.113.1" }; });
after(async () => { await quiet(); await db.zoomAccount.deleteMany({ where: { zoomUserId: `z-${s}` } }); await cleanUp(); await db.$disconnect(); });

// Every call gets its own free half hour.
let slot = 0;
const nextSlot = () => { const n = slot++; return { dateKey: day(4 + Math.floor(n / 46)), time: `${String(Math.floor((n % 46) / 2)).padStart(2, "0")}:${n % 2 ? "30" : "00"}` }; };
const input = (participantEmail, extra = {}) => ({ projectId: other.id, participantName: "Pat Jones", participantEmail, ...nextSlot(), ...extra });
const mail = (name) => `${name}-${s}@example.test`;
const count = (where) => db.booking.count({ where });

/** What mail apps turn into links by themselves: something, a dot, then letters. */
const LINKABLE = /(?:https?:\/\/|www\.)\S|[\p{L}\p{N}-][.\u2024\u3002\uff0e\uff61][\p{L}]{2,}/iu;

const REAL_NAMES = [
  "Jane Doe", "Cher", "O", "Seán O'Brien", "D’Angelo Russo", "Anne-Marie Smith-Jones", "José Ñúñez", "Nguyễn Thị Ánh", "Björk Guðmundsdóttir",
  "李小龍", "山田 太郎", "김민준", "محمد بن سلمان", "דוד לוי", "Иван Петров", "Γιώργος", "अमिताभ बच्चन", "ʻAulani Kahananui", "!Xóõ ǂToma", "J.R.R. Tolkien",
  "J.K. Rowling", "St. John Smith", "St.John Smith", "Martin Luther King Jr.", "John Smith III", "X Æ A-12", "Jennifer 8. Lee", "Dr. Ama Ata Aidoo, PhD",
  "Mary (Mimi) O’Neil", "Maria/St.John/Smith", "Null", "Www Wanjiru", "Akwww. Mensah", "Http Kumar", "Dot Com", "Sam & Alex", "M.Com. Priya Rao", "😀 Sam", "Ng", "van 't Hoff", "K. S. Ravi",
];

test("real names, however unusual, are accepted", async () => {
  for (const name of REAL_NAMES) assert.equal(nameHasAddress(name), false, name);
  let n = 0;
  for (const name of ["李小龍", "Seán O'Brien", "محمد بن سلمان", "St.John Smith", "X Æ A-12", "O"]) {
    const result = await confirmBookingAction(input(mail(`real${n++}`), { participantName: name }));
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result)}`);
    assert.equal((await db.booking.findFirst({ where: { participantEmail: mail(`real${n - 1}`) } })).participantName, name, "saved as typed");
  }
});

test("names stay as typed in emails unless part of one could become a link", () => {
  for (const name of REAL_NAMES.filter((n) => !/St\.John|M\.Com/.test(n))) assert.equal(unlinkedName(name), name);
  assert.equal(unlinkedName("St.John Smith"), "St. John Smith");
  assert.equal(unlinkedName("badsite.com"), "badsite. com");
});

test("clear web and email addresses are refused with a reason, and nothing is saved or sent", async () => {
  const sent = runtime.emailSends.length;
  for (const name of ["http://bad.example", "Hi HTTPS://bad.example", "www.badsite.com", "Click WWW.badsite.com now", "badsite.com/win", "me@badsite.com", "ｗｗｗ．badsite．com", "ftp://x"]) {
    const email = mail("refused");
    assert.deepEqual(await confirmBookingAction(input(email, { participantName: name })), { ok: false, reason: "name_has_address" }, name);
    assert.deepEqual(await joinWaitlistAction({ projectId: other.id, name, email }), { ok: false, reason: "name_has_address" }, name);
  }
  for (const [name, email] of [["<b>x</b>", mail("refused")], ["   ", mail("refused")], ["Pat", "not-an-email"]]) {
    assert.deepEqual(await confirmBookingAction(input(email, { participantName: name })), { ok: false, reason: "check_details" });
    assert.deepEqual(await joinWaitlistAction({ projectId: other.id, name, email }), { ok: false, reason: "check_details" });
  }
  assert.equal(await count({ participantEmail: mail("refused") }), 0);
  assert.equal(await db.waitlistEntry.count({ where: { email: mail("refused") } }), 0);
  await quiet();
  assert.equal(runtime.emailSends.length, sent);
});

const TRICKS = ["badsite.com", "badsite.co", "Sam badsite.com now", "sub.badsite.com.au", "badsite。com", "badsite．com", "badsite｡com", "badsite․com", "badsite.\ncom", "badsite.\u0000com",
  "badsite.\u2028com", "badsite.\ufeffcom", "https://badsite.com", "www.badsite.com", "x@badsite.com", "badsite.xn--p1ai", "badsite.рф", "badsite..com",
  "badsite{{company_logo}}.com", "badsite.{{company_logo}}com", "$&badsite.com$'$`", "{{{company_logo}}}badsite.com", "{{meeting_link}}"];

test("no trick with a name leaves a link in any kind of email, in the subject, page or plain text", () => {
  for (const { category, audiences } of EMAIL_TYPES) for (const audience of audiences) {
    const template = starterTemplate(category, audience);
    // The rest of the email has its own real links, so compare with a plain name.
    const context = { ...sampleContext(category, audience), company_logo: "", meeting_link: "https://secret.example/x" };
    const plain = renderTemplate(template, { ...context, participant_name: "MARK" });
    for (const trick of TRICKS) {
      const safe = unlinkedName(trick).replace(/[\r\n]/g, "");
      assert.doesNotMatch(safe, LINKABLE, JSON.stringify(trick));
      const out = renderTemplate(template, { ...context, participant_name: trick });
      assert.equal(out.subject, plain.subject.replaceAll("MARK", () => safe), `${category} ${audience} subject`);
      const esc = (t) => t.replace(/&/g, "&amp;");
      assert.equal(out.bodyHtml, plain.bodyHtml.replaceAll("MARK", () => esc(safe)), `${category} ${audience} body`);
      assert.equal(out.bodyHtml.match(/<a /g)?.length, plain.bodyHtml.match(/<a /g)?.length);
      assert.equal(/badsite[.\u2024\u3002\uff0e\uff61][\p{L}\p{N}]/iu.test(stripHtml(out.bodyHtml) + out.subject), false, trick);
    }
  }
});

test("booking as badsite.com: every real email and invite has no link to it", async () => {
  const email = mail("bare");
  const from = runtime.emailSends.length;

  const made = await confirmBookingAction(input(email, { projectId: project.id, participantName: "badsite.com" }));
  assert.equal(made.ok, true, "a bare domain is accepted, as it could be a name like St.John");
  const booking = await db.booking.findFirst({ where: { participantEmail: email } });
  const event = graph.events.get(booking.calendarEventId);
  assert.equal(event.subject, "Booking: badsite. com");
  assert.ok(event.attendees.some((a) => a.emailAddress.name === "badsite. com"));
  await until(() => runtime.emailSends.slice(from).some((m) => m.to === email), "confirmation");

  assert.deepEqual(await requestManagePin(booking.id, email), { sent: true });
  await until(() => runtime.emailSends.slice(from).some((m) => m.subject === "Code for badsite. com"), "PIN email");
  const start = runtime.emailSends.length;
  const moved = await rescheduleBookingTime(booking.id, day(4), "23:00", "Pat");
  assert.equal(moved.ok, true, JSON.stringify(moved));
  await until(() => runtime.emailSends.slice(start).some((m) => m.to === email), "moved email");
  const movedId = (await db.booking.findFirst({ where: { rescheduledFromId: booking.id } })).id;

  const soon = new Date(Date.now() + 60 * 60000);
  await db.booking.update({ where: { id: movedId }, data: { dateKey: soon.toISOString().slice(0, 10), time: soon.toISOString().slice(11, 16) } });
  await sendReminders();
  await cancelBooking(movedId, "Pat");
  await quiet();

  const guest = await db.participant.create({ data: { projectId: project.id, name: "badsite.com", email: mail("invitee") } });
  await sendParticipantInvitation(guest.id);
  assert.deepEqual(await joinWaitlistAction({ projectId: project.id, name: "badsite.com", email: mail("queue") }), { ok: true });
  await offerNextWaitlistEntry(project.id, day(4), "22:00");

  // Zoom, whose meeting title the interviewer sees
  assert.equal((await confirmBookingAction(input(mail("zoom"), { projectId: zoomProject.id, participantName: "badsite.com" }))).ok, true);
  await until(() => zoomTopics.length, "Zoom meeting");
  assert.deepEqual(zoomTopics, ["Booking: badsite. com"]);
  await quiet();

  const emails = runtime.emailSends.slice(from);
  const kinds = new Set((await db.notificationLog.findMany({ where: { projectId: { in: [project.id, zoomProject.id] } } })).map((l) => l.category));
  for (const kind of ["booking_confirmation", "reschedule_notice", "cancellation_notice", "participant_invitation", "waitlist_offer", "reminder"]) assert.ok(kinds.has(kind), `${kind} was sent (${[...kinds]})`);
  let named = 0;
  for (const m of emails) for (const part of [m.subject, m.html, m.text ?? ""]) {
    assert.doesNotMatch(part, /badsite\.\S/i, m.subject);
    if (part.includes("badsite. com")) named++;
  }
  assert.ok(named >= 10, `the name was really in them (${named})`);
  for (const e of graph.events.values()) assert.doesNotMatch(JSON.stringify([e.subject, e.attendees, e.body]), /badsite\.\S/);
});

test("50 people on one network can book; the 51st is asked to wait, and other networks aren't", async () => {
  const results = [];
  for (let i = 0; i < 51; i++) results.push(await confirmBookingAction(input(mail(`office${i}`))));
  assert.deepEqual(results.slice(0, 50).filter((r) => !r.ok), []);
  assert.deepEqual(results[50], { ok: false, reason: "rate_limited" });
  assert.deepEqual(await joinWaitlistAction({ projectId: other.id, name: "Pat", email: mail("wl") }), { ok: true }, "counted separately");
  runtime.headerValues = { "x-forwarded-for": "203.0.113.2" };
  assert.equal((await confirmBookingAction(input(mail("elsewhere")))).ok, true);
});

test("a group on one network booking at the same moment: no slot is taken twice, and extra people are told to wait", async () => {
  // Two interviewers and 12 times, so 24 places for 55 people.
  const hosts = [await person("Group One"), await person("Group Two")];
  const group = await makeProject(owner, hosts, { sessionCapacity: 2 });
  const times = Array.from({ length: 12 }, (_, i) => `${String(8 + i).padStart(2, "0")}:00`);
  const results = await Promise.all(Array.from({ length: 55 }, (_, i) =>
    confirmBookingAction({ projectId: group.id, dateKey: day(5), time: times[i % 12], participantName: "Pat Jones", participantEmail: mail(`group${i}`) })));
  const tally = {};
  for (const r of results) { const key = r.ok ? "booked" : r.reason; tally[key] = (tally[key] ?? 0) + 1; }
  assert.equal(tally.rate_limited, 5, JSON.stringify(tally));
  // On a slow machine a few may be asked to try again, but nobody is told a free place is gone.
  assert.ok((tally.booked ?? 0) + (tally.busy ?? 0) >= 24 && tally.booked <= 24, JSON.stringify(tally));
  assert.equal(tally.booked + (tally.busy ?? 0) + (tally.slot_full ?? 0), 50, JSON.stringify(tally));

  const saved = await db.booking.findMany({ where: { projectId: group.id } });
  assert.equal(saved.length, tally.booked, "only the people told they're booked are saved");
  assert.equal(new Set(saved.map((b) => `${b.adminId} ${b.time}`)).size, tally.booked, "each interviewer has one person at a time");
  assert.equal(new Set(saved.map((b) => b.participantEmail)).size, tally.booked);
  results.forEach((r, i) => assert.equal(saved.some((b) => b.participantEmail === mail(`group${i}`)), r.ok));
});

test("when bookings queue too long, people are asked to try again and nothing is saved", async () => {
  const busy = { ok: false, reason: "busy" };
  const asked = input(mail("queued"));
  // The database couldn't start in time.
  const real = db.$transaction;
  db.$transaction = async () => { throw Object.assign(new Error("Unable to start a transaction in the given time."), { code: "P2028" }); };
  try { assert.deepEqual(await confirmBookingAction(asked), busy); } finally { db.$transaction = real; }
  // The only interviewer is held up by someone else's booking.
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${`badm:${host.id}`})) AS held`;
    assert.deepEqual(await confirmBookingAction(asked), busy);
  }, { timeout: 15000 });
  assert.equal(await count({ participantEmail: mail("queued") }), 0);
  assert.equal((await confirmBookingAction(asked)).ok, true, "trying again works");
});

test("one inbox gets 5 new bookings a day, across projects, spellings, cancellations and restarts", async () => {
  const spellings = [mail("Max"), mail("MAX"), `max-${s}+one@example.test`, `Max-${s}+two@EXAMPLE.test`];
  for (const [i, e] of spellings.entries()) assert.equal((await confirmBookingAction(input(e, { projectId: i % 2 ? other.id : project.id }))).ok, true, e);
  const last = await db.booking.findFirst({ where: { participantEmail: spellings[3] } });
  await cancelBooking(last.id, "Pat");
  assert.equal((await confirmBookingAction(input(mail("max")))).ok, true, "the fifth");
  __resetRateLimitsForTests(); // what a restart does
  const refused = await confirmBookingAction(input(mail("mAx")));
  assert.deepEqual(refused, { ok: false, reason: "email_limit_reached" });
  assert.deepEqual(await confirmBookingAction({ ...input(mail("max")), noEmailLimit: true, input: { noEmailLimit: true } }), refused, "a visitor can't switch it off");
  assert.equal((await confirmBookingAction(input(mail("maxine")))).ok, true, "similar addresses are other people");

  // Moving isn't a new booking.
  const mine = await db.booking.findFirst({ where: { participantEmail: mail("max"), status: "confirmed" } });
  const to = nextSlot();
  assert.equal((await rescheduleBookingTime(mine.id, to.dateKey, to.time, "Pat")).ok, true);
  // Nor is taking up an offer.
  const at = nextSlot(), expiresAt = new Date(Date.now() + 60000);
  const entry = await db.waitlistEntry.create({ data: { projectId: other.id, name: "Max", email: mail("max"), ...at, status: "offered", offeredAt: new Date(), expiresAt } });
  assert.deepEqual(await claimWaitlistOfferAction(entry.id, signWaitlistClaimToken(entry.id, expiresAt)), { ok: true });

  // A day later they can book again.
  const all = await db.booking.findMany({ where: { participantEmail: { contains: `max-${s}`, mode: "insensitive" } }, select: { id: true } });
  await db.booking.updateMany({ where: { id: { in: all.map((b) => b.id) } }, data: { createdAt: new Date(Date.now() - 25 * 3600000) } });
  assert.equal((await confirmBookingAction(input(mail("max")))).ok, true);
});

test("8 bookings sent at the same moment still stop at 5", async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => confirmBookingAction(input(mail("burst")))));
  assert.equal(results.filter((r) => r.ok).length, 5, JSON.stringify(results.map((r) => r.reason)));
  assert.equal(await count({ participantEmail: mail("burst") }), 5);
});

test("signed-in team members aren't held up by either limit; a switched-off account is", async () => {
  runtime.session = { user: { id: host.id } };
  for (let i = 0; i < 52; i++) {
    const result = await confirmBookingAction(input(mail("byadmin")));
    assert.equal(result.ok, true, `${i}: ${JSON.stringify(result)}`);
  }
  const gone = await person("Gone Admin", { isActive: false });
  runtime.session = { user: { id: gone.id } };
  assert.deepEqual(await confirmBookingAction(input(mail("byadmin"))), { ok: false, reason: "email_limit_reached" });
});

test("capital letters no longer get round a project's maximum, and existing bookings stay exactly as they were", async () => {
  // Made before the fix: one person, twice, over the maximum of one.
  const old = [];
  for (const e of [mail("Cap"), mail("CAP")]) {
    old.push((await db.booking.create({ data: { ...input(e, { projectId: limited.id }), adminId: host.id, status: "confirmed", createdAt: new Date(Date.now() - 3 * 86400000) } })).id);
  }
  const rows = () => db.booking.findMany({ where: { id: { in: old } }, orderBy: { id: "asc" } });
  const was = await rows();
  assert.equal(await getParticipantBookingCount(limited.id, mail("cap")), 2);
  for (const e of [mail("cap"), mail("cAp")]) assert.deepEqual(await confirmBookingAction(input(e, { projectId: limited.id })), { ok: false, reason: "max_bookings_reached" });
  await quiet();
  assert.deepEqual(await rows(), was, "nothing changed, moved or cancelled");
  assert.equal((await confirmBookingAction(input(mail("cap_").replace("_-", "x-"), { projectId: limited.id }))).ok, true);
  // They can still move and cancel what they have.
  const to = nextSlot();
  assert.equal((await rescheduleBookingTime(old[0], to.dateKey, to.time, "Cap")).ok, true);
  const cancelled = await cancelBooking(old[1], "Cap");
  assert.ok(cancelled);
  assert.equal((await db.booking.findUnique({ where: { id: old[1] } })).status, "cancelled");
});
