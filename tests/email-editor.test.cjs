const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { getSchema } = require("@tiptap/core");
const { bodyExtensions, subjectExtensions } = require("../components/email-editor/extensions.ts");
const { openTemplate, writeTemplate, sameTemplate, openSubject, writeSubject } = require("../lib/email-document.ts");
const { sanitizeTemplateHtml, renderTemplate } = require("../lib/template-utils.ts");
const { EMAIL_TYPES, fieldsFor, findProblems, sampleContext } = require("../lib/email-fields.ts");
const { sessionCard, starterTemplate } = require("../lib/email-starters.ts");

const options = { labelFor: (k) => k, isAvailable: () => true };
const schema = getSchema(bodyExtensions(options));
const subjectSchema = getSchema(subjectExtensions(options));

/** Same trip the browser makes: open, load into the editor's rules, write back. */
function throughEditor(html) {
  const opened = openTemplate(html);
  assert.equal(opened.ok, true, opened.reason);
  const node = schema.nodeFromJSON(opened.doc);
  node.check();
  return sanitizeTemplateHtml(writeTemplate(node.toJSON(), opened.wrapper));
}

const seed = fs.readFileSync(path.join(__dirname, "../prisma/seed.ts"), "utf8").replace(/\r\n/g, "\n")
  .split("const TEMPLATES:")[1].split("  ];")[0];
const builtIns = [...seed.matchAll(/category: "(\w+)",\s*audience: "(\w+)",\s*subject: "([^\n]*)",\s*bodyHtml:\s*`([\s\S]*?)`/g)]
  .map(([, category, audience, subject, raw]) => ({ name: `${category}/${audience}`, category, audience, subject, stored: sanitizeTemplateHtml(raw) }));

test("all 15 built-in templates open and write back byte-identical", () => {
  assert.equal(builtIns.length, 15);
  for (const t of builtIns) {
    assert.equal(throughEditor(t.stored), t.stored, t.name);
    assert.equal(writeSubject(subjectSchema.nodeFromJSON(openSubject(t.subject)).toJSON()), t.subject, t.name);
  }
});

test("starters open, survive the clean-up, use only received fields and have no problems", () => {
  for (const type of EMAIL_TYPES) {
    for (const audience of type.audiences) {
      const name = `${type.category}/${audience}`;
      const starter = starterTemplate(type.category, audience);
      assert.ok(starter.subject && starter.bodyHtml, name);
      assert.equal(sanitizeTemplateHtml(starter.bodyHtml), starter.bodyHtml, name);
      assert.equal(throughEditor(starter.bodyHtml), starter.bodyHtml, name);
      assert.deepEqual(findProblems(type.category, starter.subject, starter.bodyHtml), [], name);
      const rendered = renderTemplate(starter, sampleContext(type.category, audience));
      assert.doesNotMatch(rendered.subject + rendered.bodyHtml, /\{\{/, name);
    }
  }
});

test("bold, italic, lists, links and blank lines survive the clean-up", () => {
  const html = '<div style="font-family:sans-serif;max-width:600px;margin:0 auto">\n'
    + '<p>A <strong>bold <em>both</em></strong> &amp; <em>italic</em> <a href="{{booking_link}}" style="color:#4338CA">link</a></p>\n'
    + "<p><br /></p>\n"
    + '<ul style="margin:0 0 16px;padding:0 0 0 24px">\n<li style="margin:0 0 4px">One {{project_name}}</li>\n<li style="margin:0 0 4px">Two</li>\n</ul>\n'
    + "</div>";
  assert.equal(sanitizeTemplateHtml(html), html);
  assert.equal(throughEditor(html), html);
});

test("templates the writing box cannot hold are refused, not altered", () => {
  for (const html of [
    '<div style="max-width:600px"><p>a</p>loose</div>',
    '<div style="max-width:600px"><p><img src="https://x.test/a.png" /></p></div>',
    '<div style="max-width:600px">{{#unless is_feedback}}<p>a</p><p>b</p>{{/unless is_feedback}}</div>',
    '<div style="max-width:600px"><p>Hi {{#unless is_feedback}}there{{/unless is_feedback}}</p></div>',
    '<div style="max-width:600px"><p>a</p></div><p>after</p>',
  ]) assert.equal(openTemplate(html).ok, false, html);
});

test("optional card lines still hide when empty", () => {
  const body = starterTemplate("booking_confirmation", "super_admin").bodyHtml;
  const ctx = sampleContext("booking_confirmation", "super_admin");
  const ready = renderTemplate({ subject: "", bodyHtml: body }, ctx).bodyHtml;
  assert.match(ready, /Interviewer:/);
  assert.match(ready, /Join Microsoft Teams meeting/);
  assert.match(ready, /Zoom account:/);
  assert.doesNotMatch(ready, /on its way/);
  const pending = renderTemplate({ subject: "", bodyHtml: body }, {
    ...ctx, is_feedback: "true", has_meeting_link: "", no_meeting_link: "true", no_zoom_account: "true",
  }).bodyHtml;
  assert.doesNotMatch(pending, /Interviewer:|Join|Zoom account:/);
  assert.match(pending, /on its way/);
});

test("missing essentials and unavailable fields are explained in plain English", () => {
  assert.deepEqual(findProblems("participant_invitation", "Hi", "<p>Hi</p>"),
    ["This invitation has no sign-up link, so the recipient can't accept."]);
  const problems = findProblems("participant_invitation", "{{session_date}}", '<p><a href="{{booking_link}}">x</a></p>');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Session date.*isn't available/);
  assert.match(findProblems("participant_invitation", "", '{{booking_link}}<a href="">x</a>')[0], /doesn't go anywhere/);
  // The built-in templates must not raise false alarms about received fields.
  for (const t of builtIns.filter((b) => EMAIL_TYPES.some((e) => e.category === b.category))) {
    assert.ok(!findProblems(t.category, t.subject, t.stored).some((m) => m.includes("isn't available")), t.name);
  }
});

test("only offers what an email receives, and never internal flags", () => {
  const keys = (c, a) => fieldsFor(c, a).map((f) => f.key);
  assert.ok(!keys("booking_confirmation", "participant").includes("zoom_account_email"));
  assert.ok(keys("booking_confirmation", "super_admin").includes("zoom_account_email"));
  assert.ok(!keys("waitlist_offer", "participant").includes("time_zone"));
  assert.ok(!keys("participant_invitation", "participant").includes("session_date"));
  for (const type of EMAIL_TYPES) assert.ok(!keys(type.category, type.audiences[0]).some((k) => /^(is|has|no)_/.test(k)));
  assert.equal(sessionCard("participant_invitation", "participant"), null);
});

test("spacing-only differences count as unchanged", () => {
  assert.equal(sameTemplate('<div style="margin:0;">\n<p>a</p>\n</div>', '<div style="margin:0"><p>a</p></div>'), true);
  assert.equal(sameTemplate("<p>a</p>", "<p>b</p>"), false);
});
