const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { after, test } = require("node:test");

const TENANT = "11111111-2222-4333-8444-555555555555";
const PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
process.env.AZURE_AD_TENANT_ID = TENANT;
process.env.AZURE_AD_CLIENT_ID = "test-client";
process.env.AZURE_AD_CLIENT_SECRET = "test-secret";

const { db } = require("../lib/db.ts");
const { azureTokenEndpoint } = require("../lib/azure-tenant.ts");
const { linkAzureAdminAccount } = require("../lib/data/auth-invite.ts");
const { refreshAzureToken } = require("../lib/graph/refresh.ts");
const { getOwnerGraphStatus } = require("../lib/graph/tokens.ts");

const ids = [];
const realFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = realFetch;
  await db.admin.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
});

async function addAdmin() {
  const admin = await db.admin.create({
    data: { name: "Token Test", initials: "TT", email: `token-${randomUUID()}@example.test` },
  });
  ids.push(admin.id);
  return admin;
}

// Same shape Auth.js hands to the signIn callback: the raw Microsoft response,
// including fields that have no column on Account.
function microsoftAccount(sub, label) {
  return {
    provider: "azure-ad", type: "oidc", providerAccountId: sub,
    token_type: "bearer", scope: "openid", expires_in: 3600, ext_expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    access_token: `access-${label}`, refresh_token: `refresh-${label}`, id_token: `id-${label}`,
  };
}

function signIn(admin, account, tenantId = TENANT) {
  return linkAzureAdminAccount({
    expectedTenantId: TENANT, tenantId, email: admin.email,
    providerAccountId: account.providerAccountId, account,
  });
}

const stored = (sub) => db.account.findUnique({
  where: { provider_providerAccountId: { provider: "azure-ad", providerAccountId: sub } },
});

test("token endpoint is pinned to our tenant", () => {
  assert.equal(azureTokenEndpoint(TENANT), `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
  for (const bad of [undefined, "", "common", "organizations", "consumers"]) {
    assert.throws(() => azureTokenEndpoint(bad), /AZURE_AD_TENANT_ID must be set/);
  }
});

test("first sign-in links and a repeat sign-in replaces the stored tokens", async () => {
  const admin = await addAdmin();
  const sub = `sub-${randomUUID()}`;
  assert.deepEqual(await signIn(admin, microsoftAccount(sub, "first")), { ok: true, adminId: admin.id, linkedNow: true });
  assert.equal((await stored(sub)).refresh_token, "refresh-first");

  assert.deepEqual(await signIn(admin, microsoftAccount(sub, "second")), { ok: true, adminId: admin.id, linkedNow: false });
  const row = await stored(sub);
  assert.equal(row.refresh_token, "refresh-second");
  assert.equal(row.access_token, "access-second");
  assert.equal(row.userId, admin.id);

  const { refresh_token, ...withoutRefresh } = microsoftAccount(sub, "third");
  await signIn(admin, withoutRefresh);
  assert.equal((await stored(sub)).refresh_token, "refresh-second", "a missing refresh token must not erase the saved one");
});

test("rejected sign-ins never change stored tokens", async () => {
  const admin = await addAdmin();
  const other = await addAdmin();
  const sub = `sub-${randomUUID()}`;
  await signIn(admin, microsoftAccount(sub, "good"));

  for (const tenantId of [PERSONAL_TENANT, randomUUID(), undefined]) {
    assert.deepEqual(await linkAzureAdminAccount({
      expectedTenantId: TENANT, tenantId, email: admin.email, providerAccountId: sub, account: microsoftAccount(sub, "bad"),
    }), { ok: false, reason: "tenant_mismatch" });
  }
  assert.deepEqual(await signIn(other, microsoftAccount(sub, "bad")), { ok: false, reason: "identity_linked_to_other_admin" });
  await db.admin.update({ where: { id: admin.id }, data: { isActive: false } });
  assert.deepEqual(await signIn(admin, microsoftAccount(sub, "bad")), { ok: false, reason: "deactivated" });
  assert.equal((await stored(sub)).refresh_token, "refresh-good");
});

test("expired tokens refresh through our tenant, and a failure recovers after signing in again", async () => {
  const admin = await addAdmin();
  const sub = `sub-${randomUUID()}`;
  await signIn(admin, microsoftAccount(sub, "old"));
  const { id } = await stored(sub);
  const expire = () => db.account.update({ where: { id }, data: { expires_at: 1 } });
  const calls = [];
  let reply = { status: 200, body: { access_token: "access-new", refresh_token: "refresh-new", expires_in: 3600 } };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: new URLSearchParams(init.body) });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };

  await expire();
  assert.equal(await refreshAzureToken(id), "access-new");
  assert.equal(calls[0].url, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
  assert.equal(calls[0].body.get("refresh_token"), "refresh-old");
  const scope = calls[0].body.get("scope")?.split(" ") ?? [];
  for (const needed of ["offline_access", "https://graph.microsoft.com/Calendars.ReadWrite", "https://graph.microsoft.com/OnlineMeetings.ReadWrite"]) {
    assert.ok(scope.includes(needed), `renewing asks for ${needed}`);
  }
  assert.equal((await stored(sub)).refresh_token, "refresh-new");

  await expire();
  reply = { status: 400, body: { error: "invalid_grant", error_codes: [700082] } };
  assert.deepEqual(await getOwnerGraphStatus(admin.id), { connected: false, reason: "token_error" });

  await signIn(admin, microsoftAccount(sub, "reconnected"));
  assert.equal((await getOwnerGraphStatus(admin.id)).connected, true);
  assert.equal((await stored(sub)).refresh_token, "refresh-reconnected");
});
