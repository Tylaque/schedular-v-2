import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireActiveSession, isOrgOwner } from "@/lib/authz";
import { listDeletedProjects } from "@/lib/data/project-deletion";
import DeletedProjectsClient from "@/components/DeletedProjectsClient";

export const dynamic = "force-dynamic";

export default async function DeletedProjectsPage() {
  const actor = await requireActiveSession(() => null);
  if (!actor || !isOrgOwner(actor.role)) redirect("/admin/projects");

  const projects = await listDeletedProjects();

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6">
      <Link
        href="/admin/projects"
        className="inline-flex items-center gap-1 min-h-[44px] text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
      >
        <ArrowLeft className="w-4 h-4" /> Back to projects
      </Link>
      <h1 className="text-xl font-bold text-gray-900 dark:text-gray-50">Deleted projects</h1>
      <p className="mt-1 mb-6 text-sm text-gray-600 dark:text-gray-300">
        Nothing here has been erased. Restoring a project makes its booking links work again. It doesn&apos;t send any emails by itself.
      </p>
      <DeletedProjectsClient
        projects={projects.map((p) => ({
          id: p.id,
          name: p.name,
          company: p.company,
          initials: p.brandingLogoInitial,
          color: p.brandingPrimaryColor,
          deletedOn: p.deletedAt!.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
          deletedByName: p.deletedByName,
          bookings: p._count.bookings,
          participants: p._count.participants,
        }))}
      />
    </div>
  );
}
