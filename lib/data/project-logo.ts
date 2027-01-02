import { db } from "@/lib/db";
import { recordAudit } from "@/lib/data/audit";
import { logoPath, type LogoInfo } from "@/lib/logo";
import type { ProcessedLogo } from "@/lib/logo-image";
import type { EmailLogo } from "@/lib/email-logo";

/** Everything but the picture, so lists of projects stay quick. */
export const LOGO_SELECT = { key: true, version: true, width: true, height: true } as const;
type LogoRow = { key: string; version: string; width: number; height: number };

export function logoInfo(row: LogoRow | null | undefined): LogoInfo | null {
  return row ? { src: logoPath(row), width: row.width, height: row.height } : null;
}

/** For the public address: the picture and its type, and nothing about the project. */
export async function getPublicLogo(key: string) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key)) return null;
  return db.projectLogo.findFirst({
    where: { key, project: { deletedAt: null } },
    select: { image: true, contentType: true },
  });
}

/** Deleted projects' logos have no public address, so the owner's list carries the pictures itself. */
export async function getDeletedProjectLogos(): Promise<Map<string, LogoInfo>> {
  const rows = await db.projectLogo.findMany({ where: { project: { deletedAt: { not: null } } } });
  return new Map(rows.map((r) => [r.projectId, {
    src: `data:${r.contentType};base64,${Buffer.from(r.image).toString("base64")}`, width: r.width, height: r.height,
  }]));
}

/** Saves a new logo, or removes it. The address stays the same when a logo is replaced. */
export async function saveProjectLogo(projectId: string, logo: ProcessedLogo | null, actor: { id: string; name: string }): Promise<void> {
  const before = await db.projectLogo.findUnique({ where: { projectId }, select: { version: true } });
  if (logo) await db.projectLogo.upsert({ where: { projectId }, create: { projectId, ...logo }, update: logo });
  else await db.projectLogo.deleteMany({ where: { projectId } });
  if (before?.version === logo?.version) return;
  await recordAudit({
    action: "project_updated", actorType: "admin", actorId: actor.id, actorLabel: actor.name, entityType: "Project", entityId: projectId,
    projectId, afterState: { logo: !logo ? "removed" : before ? "replaced" : "added" },
  });
}

/**
 * The logo for an email about this project. Mail apps need a full web address,
 * so without the site address setting the email simply has no logo. A problem
 * here must never stop an email being sent.
 */
export async function getEmailLogo(projectId: string | null | undefined): Promise<EmailLogo | null> {
  const site = process.env.NEXT_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (!projectId || !site) return null;
  try {
    const row = await db.projectLogo.findFirst({
      where: { projectId, project: { deletedAt: null } },
      select: { ...LOGO_SELECT, project: { select: { company: true } } },
    });
    return row && { url: site + logoPath(row), width: row.width, height: row.height, company: row.project.company };
  } catch (err) {
    console.error("[logo] Sending an email without its logo:", err);
    return null;
  }
}
