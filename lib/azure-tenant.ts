const TENANT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireAzureTenantId(value: string | undefined): string {
  const tenantId = value?.trim();
  if (!tenantId || !TENANT_UUID.test(tenantId)) {
    throw new Error("AZURE_AD_TENANT_ID must be set to a valid tenant UUID; Microsoft sign-in is disabled.");
  }
  return tenantId;
}

export function azureTenantIssuer(tenantId: string): string {
  return `https://login.microsoftonline.com/${requireAzureTenantId(tenantId)}/v2.0`;
}

/** Token endpoint for our own tenant. A single-tenant app cannot use /common. */
export function azureTokenEndpoint(tenantId: string | undefined): string {
  return `https://login.microsoftonline.com/${requireAzureTenantId(tenantId)}/oauth2/v2.0/token`;
}

/** The permissions we ask Microsoft for, at sign-in and when renewing a token. */
export const AZURE_SCOPES =
  "openid profile email offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Calendars.ReadWrite https://graph.microsoft.com/OnlineMeetings.ReadWrite";
