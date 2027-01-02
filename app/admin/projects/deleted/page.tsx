import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireActiveSession, isOrgOwner } from "@/lib/authz";
import { listDeletedProjects } from "@/lib/data/project-deletion";
import { getDeletedProjectLogos } from "@/lib/data/project-logo";
import DeletedProjectsClient from "@/components/DeletedProjectsClient";
import CountPill from "@/components/shared/CountPill";
import { dtScreenVars, pageTitleStyle, pageSubtitleStyle } from "@/lib/design-tokens";

export const dynamic = "force-dynamic";

export default async function DeletedProjectsPage() {
  const actor = await requireActiveSession(() => null);
  if (!actor || !isOrgOwner(actor.role)) redirect("/admin/projects");

  const [projects, logos] = await Promise.all([listDeletedProjects(), getDeletedProjectLogos()]);

  return (
    <div className="max-w-5xl mx-auto p-6" style={dtScreenVars()}>
      <Link
        href="/admin/projects"
        className="inline-flex items-center gap-1 min-h-[44px] text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
      >
        <ArrowLeft className="w-4 h-4" /> Back to projects
      </Link>
      <h1 className="flex items-center gap-2 dt-text-primary" style={{ ...pageTitleStyle, color: undefined }}>
        Deleted projects
        {projects.length > 0 && <CountPill count={projects.length} />}
      </h1>
      {projects.length > 0 && (
        <p className="mt-1 dt-text-secondary" style={{ ...pageSubtitleStyle, color: undefined }}>
          Nothing here has been erased. Restore a project to use it again. Restoring doesn&apos;t send any emails.
        </p>
      )}
      <div className="mt-6" />
      <DeletedProjectsClient
        projects={projects.map((p) => ({
          id: p.id,
          name: p.name,
          company: p.company,
          initials: p.brandingLogoInitial,
          color: p.brandingPrimaryColor,
          logo: logos.get(p.id) ?? null,
          deletedOn: p.deletedAt!.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
          deletedByName: p.deletedByName,
          bookings: p._count.bookings,
          participants: p._count.participants,
        }))}
      />
    </div>
  );
}
