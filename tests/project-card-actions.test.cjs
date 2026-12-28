const assert = require("node:assert/strict");
const { test } = require("node:test");
const React = require("react");
globalThis.React = React; // Next.js supplies this when it compiles components
const { renderToStaticMarkup } = require("react-dom/server");
// The test preload's next/navigation has no router, so add one for this file.
const Module = require("node:module");
const load = Module._load;
Module._load = function (request, ...rest) {
  const loaded = load.call(this, request, ...rest);
  return request === "next/navigation" ? { ...loaded, useRouter: () => ({ refresh() {} }) } : loaded;
};
const { default: ProjectsClient } = require("../components/ProjectsClient.tsx");

const project = {
  id: "p1", slug: "spring-interviews", name: "Spring interviews", company: "Co", status: "active",
  ownerId: "a1", ownerName: "Ann", admins: [], meetingPlatformPreference: "teams",
  availabilityLockDate: new Date("2027-01-01T00:00:00Z"),
  branding: { logoInitial: "SI", primaryColor: "#4338CA", senderName: "T" },
};

function page(canDelete, deletedCount = 0) {
  const list = React.createElement(ProjectsClient, {
    projects: [project], editableProjectIds: ["p1"], canDelete, deletedCount,
    ownerStatusMap: new Map(), zoomPoolConfigured: false,
  });
  return renderToStaticMarkup(list);
}

const render = (canDelete) => page(canDelete).match(/<article[\s\S]*<\/article>/)[0];

test("the owner's card has one link and a labelled trash icon, with no Edit or Delete text", () => {
  const card = render(true);
  assert.equal(card.match(/<a /g).length, 1);
  assert.match(card, /<a [^>]*href="\/admin\/projects\/spring-interviews\/edit"/);
  assert.equal(card.match(/<button/g).length, 1);
  assert.match(card, /<button[^>]*title="Delete project"[^>]*aria-label="Delete project"[^>]*aria-describedby="project-p1-name"/);
  assert.match(card, /id="project-p1-name"/);
  assert.doesNotMatch(card, />\s*(Edit|Delete)\s*</);
  assert.doesNotMatch(card.match(/<a [\s\S]*<\/a>/)[0], /<button/, "the icon must sit outside the link");
});

test("anyone else's card still opens the project but has no trash icon", () => {
  const card = render(false);
  assert.match(card, /href="\/admin\/projects\/spring-interviews\/edit"/);
  assert.doesNotMatch(card, /<button|Delete project/);
});

test("the Deleted button shows its count to the owner only, and hides at zero", () => {
  assert.match(page(true, 2), /href="\/admin\/projects\/deleted"[^>]*>Deleted<span[^>]*>2<\/span>/);
  assert.doesNotMatch(page(true, 0), /projects\/deleted/);
  assert.doesNotMatch(page(false, 2), /projects\/deleted/);
});
