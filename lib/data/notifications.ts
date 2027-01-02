import { db } from "@/lib/db";
import { getEmailLogo } from "@/lib/data/project-logo";
import { renderWithLogo } from "@/lib/email-logo";
import { recordAudit } from "@/lib/data/audit";
import type { EmailCategory, EmailAudience, NotificationStatus } from "@prisma/client";
import { renderTemplate } from "@/lib/data/templates";
import { sampleContext } from "@/lib/email-fields";
import { ALL_CATEGORIES } from "@/lib/template-utils";

/**
 * Lists recent notification logs, optionally scoped to the given owner's
 * projects. Matches the app-wide scoping convention: org_owner passes no
 * ownerId (sees all projects); super_admin / admin pass their own id.
 */
export async function listNotificationLogs(ownerId?: string, limit = 100) {
  const where = ownerId ? { project: { ownerId } } : {};
  return db.notificationLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}

export const CATEGORY_LABEL = new Map(ALL_CATEGORIES.map((c) => [c.value, c.label]));

export async function logNotification(input: {
  templateId?: string;
  category: EmailCategory;
  projectId?: string;
  recipientEmail: string;
  recipientRole: EmailAudience;
  subject: string;
  renderedBody: string;
  status: NotificationStatus;
  hoursBefore?: number;
  dedupKey?: string;
}) {
  return db.notificationLog.create({
    data: {
      templateId: input.templateId ?? null,
      category: input.category,
      projectId: input.projectId ?? null,
      recipientEmail: input.recipientEmail,
      recipientRole: input.recipientRole,
      subject: input.subject,
      renderedBody: input.renderedBody,
      status: input.status,
      hoursBefore: input.hoursBefore ?? null,
      dedupKey: input.dedupKey ?? null,
    },
  });
}

export type TemplateDraft = {
  category: EmailCategory;
  audience: EmailAudience;
  subject: string;
  bodyHtml: string;
};

/**
 * Stubbed send — does NOT send a real email. Renders the template (or an unsaved
 * draft of it) with sample data and writes a log row with status "test".
 * This is the placeholder until Microsoft Graph mail-send is integrated.
 */
export async function sendTestEmail(
  templateId: string | null,
  recipientEmail: string,
  actor?: { id: string; name: string },
  draft?: TemplateDraft
) {
  const saved = templateId
    ? await db.emailTemplate.findUniqueOrThrow({ where: { id: templateId } })
    : null;
  const template = saved
    ? { ...saved, subject: draft?.subject ?? saved.subject, bodyHtml: draft?.bodyHtml ?? saved.bodyHtml }
    : draft ? { ...draft, id: undefined, projectId: null } : null;
  if (!template) throw new Error("Nothing to test: choose a template or pass a draft.");

  const rendered = renderWithLogo(template, sampleContext(template.category, template.audience), await getEmailLogo(template.projectId));

  const log = await logNotification({
    templateId: template.id,
    category: template.category,
    projectId: template.projectId ?? undefined,
    recipientEmail,
    recipientRole: template.audience,
    subject: rendered.subject,
    renderedBody: rendered.bodyHtml,
    status: "test",
  });

  // Wait for the best-effort audit write before returning so callers can
  // reliably inspect the notification and its audit record together.
  await recordAudit({
    action: "notification_sent",
    actorType: "admin",
    actorId: actor?.id,
    actorLabel: actor?.name ?? "System",
    entityType: "NotificationLog",
    entityId: log.id,
    projectId: template.projectId ?? undefined,
    afterState: { category: template.category, recipientEmail, subject: rendered.subject },
  });

  return log;
}
