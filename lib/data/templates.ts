import { db } from "@/lib/db";
import { recordAudit } from "@/lib/data/audit";
import type { EmailCategory, EmailAudience, Prisma } from "@prisma/client";
import { sanitizeTemplateHtml, type EmailTemplateWithDefault } from "@/lib/template-utils";

export type { EmailTemplateWithDefault };
export { renderTemplate } from "@/lib/template-utils";

import { ALL_CATEGORIES } from "@/lib/template-utils";
import type { EmailCategoryTuple } from "@/lib/template-utils";
import { EMAIL_TYPES, variesByAudience } from "@/lib/email-fields";

export const CATEGORIES_BY_VALUE = new Map<string, EmailCategoryTuple>(
  ALL_CATEGORIES.map((c) => [c.value, c])
);

/** One key per live slot: audience only matters where the sender uses it. */
function slotKey(category: string, audience: string): string {
  return variesByAudience(category) ? `${category}/${audience}` : category;
}

async function listActiveByScope(projectId: string | null): Promise<Map<string, Prisma.EmailTemplateGetPayload<{}>>> {
  const rows = await db.emailTemplate.findMany({
    where: { projectId, isActive: true },
    orderBy: { version: "asc" },
  });
  return new Map(rows.map((r) => [slotKey(r.category, r.audience), r]));
}

/** Every email the app sends from a template, one row per audience it differs by. */
export async function listTemplates(projectId?: string): Promise<EmailTemplateWithDefault[]> {
  const scopeMap = projectId
    ? await listActiveByScope(projectId)
    : new Map<string, Prisma.EmailTemplateGetPayload<{}>>();
  const globalMap = await listActiveByScope(null);

  const result: EmailTemplateWithDefault[] = [];
  const slots = EMAIL_TYPES.flatMap((type) => type.audiences.map((audience) => ({ category: type.category, audience })));
  for (const { category, audience } of slots) {
    const local = scopeMap.get(slotKey(category, audience));
    const global = globalMap.get(slotKey(category, audience));
    if (local) {
      result.push({ ...local, isGlobalDefault: false });
    } else if (global) {
      result.push({ ...global, isGlobalDefault: true });
    } else {
      result.push({
        id: "",
        category: category as EmailCategory,
        audience,
        projectId: projectId ?? null,
        subject: "",
        bodyHtml: "",
        version: 0,
        isActive: false,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        isGlobalDefault: true,
      });
    }
  }
  return result;
}

export async function getTemplateHistory(
  category: EmailCategory,
  audience: EmailAudience,
  projectId?: string
): Promise<Prisma.EmailTemplateGetPayload<{}>[]> {
  const where: Prisma.EmailTemplateWhereInput = {
    category,
    ...(variesByAudience(category) ? { audience } : {}),
  };
  if (projectId !== undefined) {
    where.projectId = projectId;
  } else {
    where.projectId = null;
  }
  return db.emailTemplate.findMany({
    where,
    orderBy: { version: "desc" },
  });
}

export async function getActiveTemplate(
  category: EmailCategory,
  projectId?: string
): Promise<Prisma.EmailTemplateGetPayload<{}>> {
  if (projectId) {
    const projectTemplate = await db.emailTemplate.findFirst({
      where: { category, projectId, isActive: true },
    });
    if (projectTemplate) return projectTemplate;
  }

  const globalTemplate = await db.emailTemplate.findFirst({
    where: { category, projectId: null, isActive: true },
  });

  if (!globalTemplate) {
    throw new Error(
      `No active email template found for category "${category}". Ensure seed templates have been run.`
    );
  }

  return globalTemplate;
}

export async function getActiveTemplateByAudience(
  category: EmailCategory,
  audience: EmailAudience,
  projectId?: string
): Promise<Prisma.EmailTemplateGetPayload<{}>> {
  if (projectId) {
    const projectTemplate = await db.emailTemplate.findFirst({
      where: { category, audience, projectId, isActive: true },
    });
    if (projectTemplate) return projectTemplate;
  }

  const globalTemplate = await db.emailTemplate.findFirst({
    where: { category, audience, projectId: null, isActive: true },
  });

  if (!globalTemplate) {
    throw new Error(
      `No active email template found for category "${category}" audience "${audience}". Ensure seed templates have been run.`
    );
  }

  return globalTemplate;
}

/** Saves a new live version. Saving what is already live changes nothing. */
export async function createTemplateVersion(input: {
  category: EmailCategory;
  audience: EmailAudience;
  projectId: string | null;
  subject: string;
  bodyHtml: string;
  actor?: { id: string; name: string };
}): Promise<Prisma.EmailTemplateGetPayload<{}>> {
  const bodyHtml = sanitizeTemplateHtml(input.bodyHtml);
  const { template: result, unchanged } = await db.$transaction(async (tx) => {
    // The rows this save replaces. Without the audience, saving the admin
    // confirmation would retire the participant's and stop those emails.
    const replaced: Prisma.EmailTemplateWhereInput = {
      category: input.category,
      projectId: input.projectId ?? null,
      isActive: true,
      ...(variesByAudience(input.category) ? { audience: input.audience } : {}),
    };
    const currentActive = await tx.emailTemplate.findFirst({
      where: replaced,
      orderBy: { version: "desc" },
    });

    if (
      currentActive &&
      currentActive.audience === input.audience &&
      currentActive.subject === input.subject &&
      (currentActive.bodyHtml === input.bodyHtml || currentActive.bodyHtml === bodyHtml)
    ) {
      return { template: currentActive, unchanged: true };
    }

    const nextVersion = currentActive ? currentActive.version + 1 : 1;

    if (currentActive) {
      await tx.emailTemplate.updateMany({ where: replaced, data: { isActive: false } });
    }

    const created = await tx.emailTemplate.create({
      data: {
        category: input.category,
        audience: input.audience,
        projectId: input.projectId ?? null,
        subject: input.subject,
        bodyHtml,
        version: nextVersion,
        isActive: true,
      },
    });

    return { template: created, unchanged: false };
  });
  if (unchanged) return result;

  // Audit: non-blocking, outside transaction
  recordAudit({
    action: result.version === 1 ? "template_created" : "template_updated",
    actorType: "admin",
    actorId: input.actor?.id,
    actorLabel: input.actor?.name ?? "System",
    entityType: "EmailTemplate",
    entityId: result.id,
    projectId: result.projectId ?? undefined,
    beforeState: result.version === 1 ? undefined : { previousVersion: result.version - 1 },
    afterState: { category: result.category, audience: result.audience, subject: result.subject, version: result.version },
  }).catch(() => {});

  return result;
}
