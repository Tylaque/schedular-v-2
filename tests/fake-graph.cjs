// A stand-in for Microsoft Graph and a small team, shared by the Teams tests.
const { randomUUID } = require("node:crypto");
process.env.AUTH_SECRET ??= "fake-graph-test-secret";
process.env.RESEND_API_KEY = "fake-graph-test-key";
process.env.NEXT_PUBLIC_BASE_URL = "https://app.example.test";

globalThis.React = require("react"); // Next.js supplies this when it compiles pages
const runtime = globalThis.__AUTH_MATRIX__;
const { db } = require("../lib/db.ts");
const realFetch = globalThis.fetch;

/** Calendars and separate meetings, by the access token (so by the person) that owns them. */
const graph = { events: new Map(), meetings: new Map(), calls: [], refuse: null, before: null, hideLinkOnce: false };
let next = 0;
const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status });

globalThis.fetch = async (url, init = {}) => {
  const path = String(url).split("/me/")[1];
  if (!path) return json(500, {});
  const method = init.method ?? "GET";
  const who = init.headers.Authorization.replace("Bearer ", "");
  const body = init.body && JSON.parse(init.body);
  graph.calls.push({ method, path, who, body });
  await graph.before?.(method, path);
  if (graph.refuse?.(method, path)) return json(500, { error: { message: "Microsoft is busy" } });
  const [kind, rawId] = path.split("?")[0].split("/");
  const store = kind === "events" ? graph.events : graph.meetings;
  if (method === "POST") {
    const id = `${kind}-${++next}`;
    const link = `https://teams.example/${id}?a=1&b=2`;
    const row = { id, who, ...body, ...(kind === "events" ? { onlineMeeting: { joinUrl: link } } : { joinWebUrl: link }) };
    store.set(id, row);
    if (graph.hideLinkOnce) { graph.hideLinkOnce = false; return json(201, { ...row, onlineMeeting: null }); }
    return json(201, row);
  }
  const row = store.get(decodeURIComponent(rawId));
  if (!row || row.who !== who) return json(404, { error: { message: "Not found" } });
  if (method === "DELETE") { store.delete(row.id); return json(204); }
  if (method === "PATCH") Object.assign(row, body);
  return json(200, row);
};

const s = randomUUID().slice(0, 8);
const adminIds = [];
const projectIds = [];
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

/** Someone available all day, every day. `microsoft` connects a work account. */
async function person(name, { microsoft = false, role = "admin", ...extra } = {}) {
  const key = `${name.toLowerCase().replace(/\W+/g, "-")}-${s}`;
  const admin = await db.admin.create({ data: {
    name, initials: name.slice(0, 2).toUpperCase(), email: `${key}@example.test`, role, accountType: "organizational", ...extra,
    ...(microsoft ? { accounts: { create: {
      type: "oidc", provider: "azure-ad", providerAccountId: key, access_token: key, refresh_token: "test-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    } } } : {}),
  } });
  adminIds.push(admin.id);
  await db.adminAvailabilityRange.createMany({
    data: [3, 4, 5, 6, 7, 8].map((n) => ({ adminId: admin.id, dateKey: day(n), startTime: "00:00", endTime: "23:30" })),
  });
  return admin;
}

async function makeProject(owner, interviewers, extra = {}) {
  const project = await db.project.create({ data: {
    slug: `p${projectIds.length}-${s}`, name: "Career session", company: "Tests", description: "",
    durationMinutes: 30, availabilityPeriodDays: 30, dailyStart: "00:00", dailyEnd: "23:30", includeWeekends: true,
    minNoticeHours: 0, timezone: "UTC", bookingDeadlineDays: 0, bufferMinutes: 0, maxSessionsPerAdminPerDay: 50,
    status: "active", availabilityLockDate: new Date(Date.now() + 90 * 86400000), brandingLogoInitial: "T",
    brandingPrimaryColor: "#111111", brandingSenderName: "Tests", meetingPlatformPreference: "teams", ownerId: owner?.id ?? null,
    admins: { create: interviewers.map((a) => ({ adminId: a.id })) }, ...extra,
  } });
  projectIds.push(project.id);
  return project;
}

/** Waits for background work to have done something. */
async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
/** For checking that something did NOT happen in the background. */
const quiet = () => new Promise((r) => setTimeout(r, 400));

async function cleanUp() {
  globalThis.fetch = realFetch;
  await db.auditLog.deleteMany({ where: { projectId: { in: projectIds } } });
  await db.notificationLog.deleteMany({ where: { projectId: { in: projectIds } } });
  await db.project.deleteMany({ where: { id: { in: projectIds } } });
  await db.admin.deleteMany({ where: { id: { in: adminIds } } });
}

module.exports = { s, db, day, graph, runtime, person, makeProject, until, quiet, cleanUp, projectIds };
