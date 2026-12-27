import { auth } from "@/auth";
import { isOrgOwner } from "@/lib/authz";
import { listTemplates } from "@/lib/data/templates";
import { EMAIL_TYPES } from "@/lib/email-fields";
import TemplateEditor from "@/components/TemplateEditor";

export const dynamic = "force-dynamic";

export default async function NewTemplatePage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; audience?: string }>;
}) {
  const [params, session, templates] = await Promise.all([searchParams, auth(), listTemplates()]);
  const type = EMAIL_TYPES.find((t) => t.category === params.category) ?? EMAIL_TYPES[0];
  const audience = type.audiences.find((a) => a === params.audience) ?? type.audiences[0];

  return (
    <TemplateEditor
      start={{ category: type.category, audience }}
      live={templates.filter((t) => t.id).map(({ id, category, audience, version }) => ({ id, category, audience, version }))}
      canSave={isOrgOwner((session?.user as { role?: string } | undefined)?.role ?? "")}
    />
  );
}
