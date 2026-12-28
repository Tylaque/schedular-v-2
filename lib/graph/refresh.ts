import { db } from "@/lib/db";
import { AZURE_SCOPES, azureTokenEndpoint } from "@/lib/azure-tenant";

export async function refreshAzureToken(accountId: string): Promise<string | null> {
  const account = await db.account.findUnique({ where: { id: accountId } });
  if (!account?.refresh_token) return null;

  if (account.expires_at && Date.now() / 1000 < account.expires_at - 60) {
    return account.access_token;
  }

  try {
    const body = new URLSearchParams({
      client_id: process.env.AZURE_AD_CLIENT_ID!,
      client_secret: process.env.AZURE_AD_CLIENT_SECRET!,
      grant_type: "refresh_token",
      refresh_token: account.refresh_token,
      // Microsoft refuses to renew some accounts without this (AADSTS900144).
      scope: AZURE_SCOPES,
    });

    const res = await fetch(azureTokenEndpoint(process.env.AZURE_AD_TENANT_ID), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    const refreshed = await res.json();
    if (!res.ok) throw refreshed;

    await db.account.update({
      where: { id: accountId },
      data: {
        access_token: refreshed.access_token,
        expires_at: Math.floor(Date.now() / 1000 + refreshed.expires_in),
        refresh_token: refreshed.refresh_token ?? account.refresh_token,
      },
    });

    return refreshed.access_token;
  } catch (error) {
    console.error("Failed to refresh Azure token for account", accountId, error);
    return null;
  }
}
