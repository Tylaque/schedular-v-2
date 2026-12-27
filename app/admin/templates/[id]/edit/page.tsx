import { auth } from "@/auth";
import { canManageProject } from "@/lib/authz";
import { db } from "@/lib/db";
import { getTemplateHistory } from "@/lib/data/templates";
import { notFound } from "next/navigation";
import TemplateActivity from "@/components/TemplateActivity";
import TemplateEditor from "@/components/TemplateEditor";

export const dynamic = "force-dynamic";

export default async function EditTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const template = await db.emailTemplate.findFirst({
    where: { id, OR: [{ projectId: null }, { project: { deletedAt: null } }] },
    include: { project: { select: { ownerId: true } } },
  });
  if (!template) notFound();

  const [session, history, logs] = await Promise.all([
    auth(),
    getTemplateHistory(template.category, template.audience, template.projectId ?? undefined),
    db.notificationLog.findMany({
      where: { templateId: template.id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, recipientEmail: true, status: true, createdAt: true },
    }),
  ]);
  const user = session?.user as Parameters<typeof canManageProject>[0] | undefined;
  // Global templates have no owner, so only organisation owners can save them.
  const canSave = !!user && canManageProject(user, template.project ?? { ownerId: null });

  return (
    <TemplateEditor
      key={template.id}
      template={{
        id: template.id,
        category: template.category,
        audience: template.audience,
        version: template.version,
        projectId: template.projectId,
        subject: template.subject,
        bodyHtml: template.bodyHtml,
      }}
      live={history.filter((h) => h.isActive).map(({ id, category, audience, version }) => ({ id, category, audience, version }))}
      canSave={canSave}
    >
      <TemplateActivity currentId={template.id} history={history} logs={logs} />
    </TemplateEditor>
  );
}
