// Company logos: which files are accepted, what the public address gives away, and how emails show them.
const assert = require("node:assert/strict");
const { test, before, beforeEach, after } = require("node:test");
const sharp = require("sharp");
const { s, db, day, runtime, person, makeProject, quiet, cleanUp } = require("./fake-graph.cjs");
const { processLogo } = require("../lib/logo-image.ts");
const { fitLogo } = require("../lib/logo.ts");
const { renderWithLogo, addLogo } = require("../lib/email-logo.ts");
const { renderTemplate } = require("../lib/template-utils.ts");
const { getEmailLogo, saveProjectLogo, getDeletedProjectLogos, LOGO_SELECT } = require("../lib/data/project-logo.ts");
const { updateProjectAction, confirmBookingAction } = require("../lib/actions.ts");
const { rescheduleBookingTime, cancelBooking } = require("../lib/data/bookings.ts");
const { offerNextWaitlistEntry } = require("../lib/data/waitlist.ts");
const { sendReminders } = require("../lib/data/reminders.ts");
const { sendTermsReminders, sendWithdrawnEmails } = require("../lib/data/consent-emails.ts");
const { saveConsentSettings } = require("../lib/data/consent.ts");
const { requestManagePin } = require("../app/manage/[bookingId]/actions.ts");
const { sendParticipantInvitation } = require("../lib/data/participants.ts");
const { inviteAssociate } = require("../lib/data/admins.ts");
const { getProjectBySlug } = require("../lib/data/projects.ts");
const { EMAIL_TYPES } = require("../lib/email-fields.ts");
const { starterTemplate } = require("../lib/email-starters.ts");
const { __resetRateLimitsForTests } = require("../lib/rate-limit.ts");
const { GET } = require("../app/api/logo/[key]/route.ts");
const { POST } = require("../app/api/project-logo/route.ts");

const svg = (w, h, inner) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${inner}</svg>`));
const wordmark = (colour, w = 600, h = 300) => svg(w, h, `<rect x="100" y="100" width="400" height="100" fill="${colour}"/>`).png().toBuffer();
const photo = (w = 800, h = 400) => sharp({ create: { width: w, height: h, channels: 3, background: "#2255aa" } }).jpeg().toBuffer();
const pixel = async (logo, x, y) => { const { data, info } = await sharp(logo.image).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)]; };
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 6);
const refused = (buffer, message) => assert.rejects(processLogo(buffer), (err) => { assert.equal(err.constructor.name, "LogoError", String(err.stack)); assert.match(err.message, message); return true; });
const actor = { id: "tester", name: "Tess Tester" };
const signIn = (p) => { runtime.session = p && { user: { id: p.id, name: p.name, email: p.email, role: p.role }, expires: new Date(Date.now() + 60000).toISOString() }; };
const open = async (key) => { const res = await GET(new Request("http://localhost/x"), { params: Promise.resolve({ key }) }); return { status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) }; };
const keyOf = async (p) => (await db.projectLogo.findUnique({ where: { projectId: p.id } }))?.key;
let owner, other, host, boss, project, logo;

before(async () => {
  owner = await person("Olive Owner", { microsoft: true, role: "super_admin" });
  other = await person("Otto Other", { role: "super_admin" });
  boss = await person("Bea Boss", { role: "org_owner" });
  host = await person("Hal Host");
  project = await makeProject(owner, [host], { company: 'Career & "Co" <Ltd>' });
  for (const type of EMAIL_TYPES) for (const audience of type.audiences)
    await db.emailTemplate.create({ data: { category: type.category, audience, projectId: project.id, ...starterTemplate(type.category, audience) } });
  await db.emailTemplate.create({ data: { category: "verification_pin", audience: "participant", projectId: project.id, subject: "Code", bodyHtml: "<p>{{company_name}}: {{pin}}</p>" } });
  logo = await processLogo(await wordmark("#1d4ed8"));
});
beforeEach(() => { __resetRateLimitsForTests(); signIn(null); runtime.headerValues = { "x-forwarded-for": "203.0.113.20" }; });
after(async () => { await quiet(); await cleanUp(); await db.$disconnect(); });

test("a logo keeps its shape, gets smaller, and has a plain background that suits it", async () => {
  const dark = await processLogo(await wordmark("#111111", 600, 300));
  assert.equal(dark.contentType, "image/png");
  assert.ok(dark.width <= 540 && dark.height <= 160 && dark.image.length < 60_000);
  assert.ok(near(await pixel(dark, 0, 0), [255, 255, 255]), "white behind a dark logo");
  // The empty space is trimmed, and the 4:1 shape inside the margin is kept.
  const { data, info } = await sharp(dark.image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let w = 0, h = 0;
  for (let x = 0; x < info.width; x++) if (data[(Math.floor(info.height / 2) * info.width + x) * 3] < 100) w++;
  for (let y = 0; y < info.height; y++) if (data[(y * info.width + Math.floor(info.width / 2)) * 3] < 100) h++;
  assert.ok(Math.abs(w / h - 4) < 0.15, `${w}x${h}`);

  const white = await processLogo(await wordmark("#ffffff"));
  assert.ok(near(await pixel(white, 0, 0), [17, 24, 39]), "dark behind a white logo");
  const badge = await processLogo(await svg(300, 300, '<circle cx="150" cy="150" r="140" fill="#1d4ed8"/><rect x="60" y="110" width="180" height="80" fill="#fff"/>').png().toBuffer());
  assert.ok(near(await pixel(badge, 0, 0), [255, 255, 255]), "white letters inside a badge don't count");

  const tall = await processLogo(await sharp({ create: { width: 400, height: 1600, channels: 3, background: "#aa2222" } }).png().toBuffer());
  assert.deepEqual([tall.width, tall.height], [40, 160]);
  const jpg = await processLogo(await photo(3000, 1500));
  assert.deepEqual([jpg.contentType, jpg.width, jpg.height], ["image/jpeg", 320, 160]);
  const small = await processLogo(await photo(60, 50));
  assert.deepEqual([small.width, small.height], [60, 50], "never enlarged");
  // Saving sends back the previewed picture, which must come out the same shape.
  for (const one of [dark, white, badge, jpg, tall]) { const again = await processLogo(one.image); assert.deepEqual([again.width, again.height, again.contentType], [one.width, one.height, one.contentType]); }
});

test("unusual but real pictures work, and hidden details are dropped", async () => {
  const gps = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#2255aa" } }).withExif({ IFD0: { Copyright: "SECRETPLACE" } }).withMetadata({ orientation: 6, density: 300 }).jpeg().toBuffer();
  const turned = await processLogo(gps);
  assert.deepEqual([turned.width, turned.height], [80, 160], "turned the right way up");
  assert.ok(!turned.image.includes("SECRETPLACE"));
  const meta = await sharp(turned.image).metadata();
  assert.deepEqual([meta.exif, meta.orientation, meta.icc], [undefined, undefined, undefined]);
  await processLogo(await sharp(await photo()).toColourspace("cmyk").jpeg().toBuffer());
  await processLogo(await sharp(await photo()).toColourspace("rgb16").png().toBuffer());
  await processLogo(await sharp(await photo()).greyscale().png().toBuffer());
  // A page hidden after a real picture doesn't survive.
  const both = Buffer.concat([await photo(), Buffer.from("<script>alert(1)</script>")]);
  assert.ok(!(await processLogo(both)).image.includes("<script>"));
});

test("anything that isn't a real PNG or JPG is refused, whatever it calls itself", async () => {
  const type = /choose a PNG or JPG/;
  for (const fake of [Buffer.alloc(0), Buffer.from("<html><script>alert(1)</script></html>"), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), Buffer.from("%PDF-1.7"), Buffer.from("MZ\x90"),
    await svg(200, 100, '<rect width="200" height="100"/>').gif().toBuffer(), await svg(200, 100, '<rect width="200" height="100"/>').webp().toBuffer()]) await refused(fake, type);
  const png = await wordmark("#111"), jpg = await photo();
  const damaged = /couldn't open this picture/;
  await refused(Buffer.concat([png.subarray(0, 8), Buffer.from("<html>not a picture</html>")]), damaged);
  await refused(Buffer.concat([jpg.subarray(0, 3), Buffer.from("<?php echo 1;")]), damaged);
  await refused(png.subarray(0, Math.floor(png.length / 2)), damaged);
  await refused(jpg.subarray(0, Math.floor(jpg.length / 2)), damaged);
  await refused(Buffer.alloc(2 * 1024 * 1024 + 1), /over 2 MB/);
  const huge = await sharp({ create: { width: 9000, height: 9000, channels: 3, background: "#fff" } }).png({ compressionLevel: 9 }).toBuffer();
  assert.ok(huge.length < 2 * 1024 * 1024, "a small file that opens into a huge picture");
  await refused(huge, /too large/);
  await refused(await sharp({ create: { width: 300, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer(), /blank/);
  await refused(await photo(20, 20), /too small/);
  await refused(await photo(2000, 60), /too long and thin/);
});

test("the preview upload checks who you are and the size before reading, and saves nothing", async () => {
  const send = (buffer, type = "image/png", headers = {}) => {
    const body = new FormData(); body.append("file", new File([buffer], "logo.png", { type }));
    const length = headers["content-length"] ?? String(buffer.length + 300);
    const req = new Request("http://localhost/api/project-logo", { method: "POST", body });
    if (length) req.headers.set("content-length", length);
    return POST(req).then(async (res) => ({ status: res.status, body: await res.json() }));
  };
  const png = await wordmark("#111");
  assert.equal((await send(png)).status, 401);
  signIn(host); assert.equal((await send(png)).status, 403);
  for (const who of [owner, boss]) {
    signIn(who);
    const ok = await send(png);
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(ok.body).sort(), ["height", "src", "width"]);
    assert.match(ok.body.src, /^data:image\/png;base64,/);
  }
  assert.deepEqual(await send(Buffer.from("<html>")), { status: 400, body: { error: "Please choose a PNG or JPG picture." } });
  assert.equal((await send(png, "image/png", { "content-length": "99999999" })).status, 413);
  assert.equal((await send(png, "image/png", { "content-length": "" })).status, 413);
  assert.equal(await db.projectLogo.count({ where: { projectId: project.id } }), 0);
});

test("saving a project adds, replaces or removes its logo, and refuses anything else", async () => {
  const { id, slug, ...p } = await db.project.findUnique({ where: { id: project.id } });
  const form = (extra) => ({ ...p, branding: { logoInitial: "T", primaryColor: "#111111", senderName: "T" }, adminIds: [host.id], ownerId: owner.id, ...extra });
  const save = (extra) => updateProjectAction(slug, form(extra));
  const row = () => db.projectLogo.findUnique({ where: { projectId: id } });
  const b64 = async (b) => (await b).toString("base64");

  signIn(other);
  assert.deepEqual(await save({ logo: await b64(photo()) }), { ok: false, reason: "unauthorized" });
  signIn(owner);
  for (const bad of ["", "!!!", await b64(Promise.resolve(Buffer.from("<svg onload=alert(1)>"))), 7, {}]) {
    const result = await save({ name: "Changed anyway", logo: bad });
    assert.equal(result.ok, false); assert.match(result.reason, /^Logo: /);
  }
  assert.equal(await row(), null);
  assert.notEqual((await db.project.findUnique({ where: { id } })).name, "Changed anyway", "nothing else is saved either");

  assert.equal((await save({ logo: await b64(photo()) })).ok, true);
  const first = await row();
  assert.equal((await save({})).ok, true);
  assert.equal((await row()).version, first.version, "left alone when it isn't mentioned");
  assert.deepEqual((await getProjectBySlug(slug)).logo, { src: `/api/logo/${first.key}?v=${first.version}`, width: first.width, height: first.height });
  assert.equal((await save({ logo: await b64(wordmark("#111")) })).ok, true);
  const second = await row();
  assert.equal(second.key, first.key, "emails already sent show the new one");
  assert.notEqual(second.version, first.version);
  assert.equal((await save({ logo: null })).ok, true);
  assert.equal(await row(), null);
  assert.equal((await getProjectBySlug(slug)).logo, null);
  const log = (await db.auditLog.findMany({ where: { projectId: id, action: "project_updated" }, orderBy: { createdAt: "asc" } })).map((a) => a.afterState?.logo).filter(Boolean);
  assert.deepEqual(log, ["added", "replaced", "removed"]);
});

test("the public address gives the picture and nothing else; deleted projects give nothing", async () => {
  await saveProjectLogo(project.id, logo, actor);
  const key = await keyOf(project);
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4/, "random");
  const shown = await open(key);
  assert.equal(shown.status, 200);
  assert.ok(shown.body.equals(logo.image));
  assert.deepEqual(shown.headers, { "cache-control": "private, max-age=300", "content-length": String(logo.image.length), "content-type": "image/png", "x-content-type-options": "nosniff" });
  const all = JSON.stringify(shown.headers) + shown.body.toString("latin1") + key;
  for (const secret of [project.id, project.slug, project.name, owner.id, owner.email]) assert.ok(!all.includes(secret));

  const nothing = { status: 404, headers: { "cache-control": "no-store" }, body: Buffer.alloc(0) };
  for (const bad of ["", "x", project.id, project.slug, "../../etc/passwd", `${key}'--`, key.toUpperCase(), "00000000-0000-4000-8000-000000000000"]) assert.deepEqual(await open(bad), nothing, bad);
  await db.project.update({ where: { id: project.id }, data: { deletedAt: new Date() } });
  assert.deepEqual(await open(key), nothing, "deleted looks the same as never existing");
  assert.equal(await getEmailLogo(project.id), null);
  assert.match((await getDeletedProjectLogos()).get(project.id).src, /^data:image\/png;base64,/, "the owner's deleted list still has it");
  await db.project.update({ where: { id: project.id }, data: { deletedAt: null } });
  assert.equal((await open(key)).status, 200, "back once restored");
});

test("every project email carries the logo once, from the site address setting", async () => {
  await saveProjectLogo(project.id, logo, actor);
  const key = await keyOf(project);
  const img = /<img src="([^"]+)" alt="([^"]*)" width="(\d+)" height="(\d+)" style="([^"]*)"/g;
  const check = (email) => {
    const found = [...email.html.matchAll(img)];
    assert.equal(found.length, 1, email.subject);
    const [, src, alt, w, h, style] = found[0];
    assert.equal(src, `https://app.example.test/api/logo/${key}?v=${logo.version}`);
    assert.equal(alt, "Career &amp; &quot;Co&quot; &lt;Ltd&gt;");
    assert.ok(w <= 180 && h <= 48 && Math.abs(w / h - logo.width / logo.height) < 0.15);
    assert.ok(style.includes(`width:${w}px;height:${h}px`));
    assert.doesNotMatch(email.html + email.subject + (email.text ?? ""), /LOGO[0-9a-f]{32}|\{\{company_logo/);
  };
  let from = runtime.emailSends.length;
  const sent = () => runtime.emailSends.slice(from);
  await confirmBookingAction({ projectId: project.id, participantName: "Pat {{company_logo}}", participantEmail: `pat-${s}@example.test`, dateKey: day(5), time: "10:00" });
  const pat = await db.participant.create({ data: { projectId: project.id, name: "Ida", email: `ida-${s}@example.test` } });
  await sendParticipantInvitation(pat.id);
  for (const [who, role] of [["new", "admin"], ["super", "super_admin"]]) await inviteAssociate({ name: "New Person", email: `${who}-${s}@example.test`, role, projectId: project.id });
  const booked = await db.booking.findFirst({ where: { projectId: project.id, status: "confirmed" } });
  assert.equal((await requestManagePin(booked.id, booked.participantEmail)).sent, true);
  const moved = await rescheduleBookingTime(booked.id, day(6), "11:00");
  await cancelBooking(moved.newBooking.id);
  await db.waitlistEntry.create({ data: { projectId: project.id, name: "Wen", email: `wen-${s}@example.test`, dateKey: day(7), time: "10:00" } });
  await offerNextWaitlistEntry(project.id, day(7), "10:00");
  const soon = new Date(Date.now() + 24 * 3600000).toISOString();
  const due = await db.booking.create({ data: { projectId: project.id, adminId: host.id, participantName: "Due", participantEmail: `due-${s}@example.test`, dateKey: soon.slice(0, 10), time: soon.slice(11, 16), termsPending: true, createdAt: new Date(Date.now() - 30 * 3600000) } });
  await saveConsentSettings(project.id, { termsRequired: true, terms: { title: "Terms", bodyHtml: "<p>x</p>" }, recordingPermission: false }, actor);
  await sendReminders(); await sendTermsReminders(); await sendWithdrawnEmails(due.id, true);
  await quiet();
  const mine = new Set((await db.notificationLog.findMany({ where: { projectId: project.id } })).map((l) => l.category));
  for (const c of ["booking_confirmation", "participant_invitation", "admin_invitation", "reschedule_notice", "cancellation_notice", "waitlist_offer", "reminder", "terms_reminder", "recording_withdrawn"]) assert.ok(mine.has(c), c);
  const emails = sent().filter((e) => e.html.includes("Career &amp;") || e.html.includes(project.name) || e.html.includes("<img"));
  assert.ok(emails.length >= 12, String(emails.length));
  assert.ok(emails.some((e) => /\d{6}/.test(e.html) && e.to === booked.participantEmail), "the code to open a booking");
  emails.filter((e) => !/alert|failed/i.test(e.subject)).forEach(check);
  await db.admin.deleteMany({ where: { email: { in: [`new-${s}@example.test`, `super-${s}@example.test`] } } });

  // The address follows the setting. Without it there's no logo, and the email still goes.
  const site = process.env.NEXT_PUBLIC_BASE_URL;
  try {
    process.env.NEXT_PUBLIC_BASE_URL = "https://somewhere.else.test/";
    assert.equal((await getEmailLogo(project.id)).url, `https://somewhere.else.test/api/logo/${key}?v=${logo.version}`);
    delete process.env.NEXT_PUBLIC_BASE_URL;
    assert.equal(await getEmailLogo(project.id), null);
    from = runtime.emailSends.length;
    await sendParticipantInvitation(pat.id);
    assert.equal(sent().length, 1);
    assert.doesNotMatch(sent()[0].html, /<img/);
  } finally { process.env.NEXT_PUBLIC_BASE_URL = site; }
});

test("saved templates keep working, with or without the old logo field", () => {
  const mark = { url: "https://a.test/api/logo/k?v=1", width: 400, height: 100, company: "Acme" };
  const show = (bodyHtml, one = mark, context = {}) => renderWithLogo({ subject: "Hi {{company_logo}}", bodyHtml }, { company_logo: "", company_name: "Acme", participant_name: "Pat", ...context }, one);
  const count = (email) => email.bodyHtml.split("<img").length - 1;
  const wrapped = '<div style="max-width:600px"><p>Hello {{participant_name}}</p><p>Bye</p></div>';
  // No logo: exactly as before.
  for (const body of [wrapped, "<p>{{company_logo}}x</p>", '<img src="{{company_logo}}" alt="a"><p>x</p>', "{{#unless company_logo}}<p>Acme</p>{{/unless company_logo}}"])
    assert.deepEqual(show(body, null), renderTemplate({ subject: "Hi {{company_logo}}", bodyHtml: body }, { company_logo: "", company_name: "Acme", participant_name: "Pat" }));
  assert.match(show(wrapped).bodyHtml, /^<div style="max-width:600px"><div style="margin:0 0 20px;"><img [^>]+><\/div><p>Hello Pat<\/p>/);
  assert.match(show("<p>Hi</p>").bodyHtml, /^<div style="margin:0 0 20px;"><img [^>]+><\/div><p>Hi<\/p>$/);
  // With the field, it goes there and nowhere else.
  for (const body of ["<p>Hi</p><p>{{company_logo}}</p>", '<p>Hi</p><img src="{{company_logo}}" width="900" height="10" alt="x">', "<p>Hi</p>{{company_logo}}<p>{{company_logo}}</p>"]) {
    const email = show(body);
    assert.equal(count(email), 1, body);
    assert.ok(email.bodyHtml.startsWith("<p>Hi</p>"));
    assert.match(email.bodyHtml, /width="180" height="45"/);
  }
  assert.doesNotMatch(show("{{#unless company_logo}}<p>No logo</p>{{/unless company_logo}}<p>Hi</p>").bodyHtml, /No logo/);
  const odd = show('<p><a href="{{company_logo}}">x</a></p>');
  assert.equal(count(odd), 1);
  assert.doesNotMatch(odd.bodyHtml + odd.subject, /LOGO[0-9a-f]{32}/);
  // A name can't place a logo or break out of it.
  const name = show("<p>{{participant_name}}</p>", mark, { participant_name: '{{company_logo}}"><img src=x>' });
  assert.equal(count(name), 1);
  assert.equal(addLogo("<p>x</p>", null), "<p>x</p>");
  assert.match(addLogo("x", { ...mark, company: '"><script>' }), /alt="&quot;&gt;&lt;script&gt;"/);
});

test("fitting never changes the shape or enlarges", () => {
  assert.deepEqual(fitLogo({ width: 540, height: 54 }, 180, 48), { width: 180, height: 18 });
  assert.deepEqual(fitLogo({ width: 40, height: 160 }, 180, 48), { width: 12, height: 48 });
  assert.deepEqual(fitLogo({ width: 60, height: 20 }, 180, 48), { width: 60, height: 20 });
  assert.deepEqual(Object.keys(LOGO_SELECT).sort(), ["height", "key", "version", "width"]);
});
