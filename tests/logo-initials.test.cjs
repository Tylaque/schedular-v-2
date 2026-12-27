const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test, after } = require("node:test");
process.env.AZURE_AD_TENANT_ID ??= "9f6e83db-7a61-4c31-a5d8-1df830f649bf";

const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const { createProjectAction, updateProjectAction } = require("../lib/actions.ts");
const { layoutLogoInitials, logoInitialsError, LOGO_INITIALS_ERROR } = require("../lib/logo-initials.ts");

process.env.RESEND_API_KEY = "";
after(() => db.$disconnect());

test("badge layout: one line up to 4 characters, two lines of at most 4 after that", () => {
  const cases = {
    "": [""], A: ["A"], CC: ["CC"], ABC: ["ABC"], ABCD: ["ABCD"],
    ABCDE: ["ABC", "DE"], ABCDEF: ["ABC", "DEF"], ABCDEFGH: ["ABCD", "EFGH"],
    "AB CDEF": ["AB", "CDEF"], "A B C D": ["A B", "C D"], "A BCDEFG": ["ABCD", "EFG"],
    "OLDER-LONGER": ["OLDE", "R-LO"],
  };
  for (const [input, lines] of Object.entries(cases)) {
    assert.deepEqual(layoutLogoInitials(input).lines, lines, input);
  }
  assert.equal(layoutLogoInitials("CC").fontSize, 16);
});

test("limit rule: 8 is allowed, 9 is not, unless it is the value already saved", () => {
  assert.equal(logoInitialsError("ABCDEFGH"), null);
  assert.equal(logoInitialsError("ABCDEFGHI"), LOGO_INITIALS_ERROR);
  assert.equal(logoInitialsError("ABCDEFGHI", "ABCDEFGHI"), null);
  assert.equal(logoInitialsError("ABCDEFGHJ", "ABCDEFGHI"), LOGO_INITIALS_ERROR);
});

test("the server enforces the limit on create and update, and keeps older longer initials", async () => {
  const suffix = randomUUID().slice(0, 8);
  const owner = await db.admin.create({ data: { name: "Initials Owner", initials: "IO", email: `initials-${suffix}@example.test`, role: "super_admin" } });
  const other = await db.admin.create({ data: { name: "Initials Other", initials: "IX", email: `initials-x-${suffix}@example.test`, role: "super_admin" } });
  const signIn = (admin) => {
    runtime.session = { user: { id: admin.id, role: admin.role }, expires: new Date(Date.now() + 60_000).toISOString() };
  };
  const input = (logoInitial, extra = {}) => ({
    name: `Initials ${suffix}`, company: "Tests", description: "", durationMinutes: 30,
    dailyStart: "09:00", dailyEnd: "17:00", includeWeekends: true, minNoticeHours: 0,
    timezone: "UTC", bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 10,
    sessionCapacity: 1, availabilityLockDate: new Date(Date.now() + 90 * 86400000),
    branding: { logoInitial, primaryColor: "#111111", senderName: "Tests" },
    availabilityPeriodDays: 30, adminIds: [], status: "draft", ...extra,
  });
  const find = () => db.project.findFirst({ where: { ownerId: owner.id } });
  try {
    signIn(owner);
    assert.deepEqual(await createProjectAction(input("ABCDEFGHI")), { ok: false, reason: LOGO_INITIALS_ERROR });
    assert.equal(await find(), null, "nothing is created when the initials are too long");

    await assert.rejects(createProjectAction(input("ABCDEFGH")), /NEXT_REDIRECT/);
    const project = await find();
    assert.equal(project.brandingLogoInitial, "ABCDEFGH");

    assert.deepEqual(await updateProjectAction(project.slug, input("ABCDEFGHI")), { ok: false, reason: LOGO_INITIALS_ERROR });
    assert.equal((await find()).brandingLogoInitial, "ABCDEFGH");

    // A project saved before the limit existed.
    await db.project.update({ where: { id: project.id }, data: { brandingLogoInitial: "OLDER-LONGER" } });
    const saved = await updateProjectAction(project.slug, input("OLDER-LONGER", { description: "changed" }));
    assert.equal(saved.ok, true);
    const row = await find();
    assert.equal(row.description, "changed");
    assert.equal(row.brandingLogoInitial, "OLDER-LONGER");
    assert.equal((await updateProjectAction(project.slug, input("OLDER-LONGEST"))).ok, false);

    signIn(other);
    assert.deepEqual(await updateProjectAction(project.slug, input("X")), { ok: false, reason: "unauthorized" });
    assert.equal((await find()).brandingLogoInitial, "OLDER-LONGER");
  } finally {
    runtime.session = null;
    await db.project.deleteMany({ where: { ownerId: owner.id } });
    await db.admin.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
  }
});
