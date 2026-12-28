const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { db } = require("../lib/db.ts");
const { createTemplateVersion, getActiveTemplate, getActiveTemplateByAudience, getTemplateHistory, listTemplates } = require("../lib/data/templates.ts");
const { sendTestEmail } = require("../lib/data/notifications.ts");

const AUDIENCES = ["participant", "admin", "super_admin"];

async function withProject(run) {
  const suffix = randomUUID().slice(0, 8);
  const project = await db.project.create({
    data: {
      slug: `tpl-audience-${suffix}`, name: "Template Audience", company: "Tests", description: "",
      durationMinutes: 30, availabilityPeriodDays: 30, dailyStart: "09:00", dailyEnd: "17:00",
      minNoticeHours: 0, timezone: "UTC", bookingDeadlineDays: 0, bufferMinutes: 0,
      maxSessionsPerAdminPerDay: 10, availabilityLockDate: new Date(Date.now() + 86400000),
      brandingLogoInitial: "T", brandingPrimaryColor: "#111111", brandingSenderName: "Tests",
    },
  });
  const save = (category, audience, subject) =>
    createTemplateVersion({ category, audience, projectId: project.id, subject, bodyHtml: "<p>x</p>" });
  try {
    await run(project, save);
  } finally {
    const rows = await db.emailTemplate.findMany({ where: { projectId: project.id }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { entityType: "EmailTemplate", entityId: { in: rows.map((r) => r.id) } } });
    await db.project.delete({ where: { id: project.id } });
  }
}

test("saving one booking confirmation leaves the other audiences live", async () => {
  await withProject(async (project, save) => {
    for (const audience of AUDIENCES) await save("booking_confirmation", audience, `${audience} v1`);
    const updated = await save("booking_confirmation", "admin", "admin v2");
    assert.equal(updated.version, 2);

    const active = await db.emailTemplate.findMany({
      where: { projectId: project.id, isActive: true }, orderBy: { subject: "asc" },
    });
    assert.deepEqual(active.map((t) => t.subject), ["admin v2", "participant v1", "super_admin v1"]);
    for (const [audience, subject] of [["participant", "participant v1"], ["admin", "admin v2"], ["super_admin", "super_admin v1"]]) {
      assert.equal((await getActiveTemplateByAudience("booking_confirmation", audience, project.id)).subject, subject);
    }
  });
});

test("saving retires every live duplicate for the same audience", async () => {
  await withProject(async (project, save) => {
    // The earlier bug could leave two live rows for one audience.
    await db.emailTemplate.createMany({
      data: [1, 2].map((version) => ({
        category: "booking_confirmation", audience: "admin", projectId: project.id,
        subject: `stale v${version}`, bodyHtml: "<p>x</p>", version, isActive: true,
      })),
    });
    await save("booking_confirmation", "admin", "fresh");
    const active = await db.emailTemplate.findMany({ where: { projectId: project.id, isActive: true } });
    assert.deepEqual(active.map((t) => [t.subject, t.version]), [["fresh", 3]]);
  });
});

test("categories sent without an audience keep a single live template", async () => {
  await withProject(async (project, save) => {
    await save("reminder", "admin", "old audience");
    await save("reminder", "participant", "new audience");
    const active = await db.emailTemplate.findMany({ where: { projectId: project.id, isActive: true } });
    assert.deepEqual(active.map((t) => t.subject), ["new audience"]);
    assert.equal((await getActiveTemplate("reminder", project.id)).subject, "new audience");
  });
});

test("saving identical content writes nothing", async () => {
  await withProject(async (project, save) => {
    const first = await save("booking_confirmation", "admin", "same");
    const again = await save("booking_confirmation", "admin", "same");
    assert.equal(again.id, first.id);
    assert.deepEqual(again.updatedAt, first.updatedAt);
    assert.equal(await db.emailTemplate.count({ where: { projectId: project.id } }), 1);
    // The same words for someone else are a different template.
    await save("booking_confirmation", "participant", "same");
    assert.equal(await db.emailTemplate.count({ where: { projectId: project.id, isActive: true } }), 2);
  });
});

test("the list shows every confirmation and only emails that are sent", async () => {
  await withProject(async (project, save) => {
    await save("booking_confirmation", "admin", "project admin copy");
    const rows = await listTemplates(project.id);
    const confirmations = rows.filter((r) => r.category === "booking_confirmation");
    assert.deepEqual(confirmations.map((r) => r.audience), AUDIENCES);
    assert.deepEqual(confirmations.map((r) => r.subject === "project admin copy"), [false, true, false]);
    assert.ok(!rows.some((r) => ["availability_request", "reminder_24h", "reminder_1h"].includes(r.category)));
    await save("booking_confirmation", "participant", "other audience");
    const history = await getTemplateHistory("booking_confirmation", "admin", project.id);
    assert.deepEqual(history.map((h) => h.subject), ["project admin copy"]);
  });
});

test("an unsaved draft can be tested, and is only logged", async () => {
  const sentBefore = globalThis.__AUTH_MATRIX__.emailSends.length;
  const log = await sendTestEmail(null, "draft-test@example.test", undefined, {
    category: "waitlist_offer", audience: "participant", subject: "For {{participant_name}}", bodyHtml: "<p>{{session_date}}</p>",
  });
  try {
    assert.equal(log.status, "test");
    assert.equal(log.templateId, null);
    assert.equal(log.subject, "For Jane Doe");
    assert.equal(log.renderedBody, "<p>Monday, July 20, 2026</p>");
    assert.equal(globalThis.__AUTH_MATRIX__.emailSends.length, sentBefore);
  } finally {
    await db.auditLog.deleteMany({ where: { entityType: "NotificationLog", entityId: log.id } });
    await db.notificationLog.delete({ where: { id: log.id } });
  }
});
