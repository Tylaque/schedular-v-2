import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { auth } from "@/auth";
import { getProjectBySlug } from "@/lib/data/projects";
import { canManageProject } from "@/lib/authz";
import { listCertifications, getProjectCertificationRequirements, getCertificationAssignments } from "@/lib/data/certifications";
import { listSessionTypes } from "@/lib/data/session-types";
import { countUpcomingBookings } from "@/lib/data/project-deletion";
import { db } from "@/lib/db";
import ProjectForm from "@/components/ProjectForm";
import { getConsentSettings, getPublishedPrivacy } from "@/lib/data/consent";

export const dynamic = "force-dynamic";

export default async function EditProjectPage({
  params,
}: {
  params: Promise<{ project: string }>;
}) {
  const { project: slug } = await params;
  const session = await auth();
  if (!session?.user?.id) return notFound();

  const project = await getProjectBySlug(slug);
  if (!project) return notFound();

  const user = { id: session.user.id, role: (session.user as any).role as "admin" | "super_admin" | "org_owner" };
  if (!canManageProject(user, project)) return notFound();

  const [certifications, requirements, assignments, sessionTypes, upcomingSessions, consentSettings, privacy] = await Promise.all([
    listCertifications(),
    getProjectCertificationRequirements(project.id),
    getCertificationAssignments(),
    listSessionTypes(),
    countUpcomingBookings(db, project),
    getConsentSettings(project.id),
    getPublishedPrivacy(),
  ]);
  const certificationsByAdmin: Record<string, string[]> = {};
  for (const a of assignments) {
    (certificationsByAdmin[a.adminId] ??= []).push(a.certificationId);
  }

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6">
        <Link
          href="/admin/projects"
          className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 mb-4 dark:text-gray-400 dark:hover:text-gray-200"
        >
          <ArrowLeft className="w-4 h-4" /> Back to projects
        </Link>
        <h1 className="text-xl font-bold text-gray-900 mb-6 dark:text-gray-50">Edit project</h1>
        <div className="mb-4">
          <Link
            href={`/admin/projects/${slug}/participants`}
            className="text-sm text-brand-600 hover:text-brand-700 font-medium"
          >
            Manage participants
          </Link>
        </div>
        <ProjectForm
          mode="edit"
          initialProject={project}
          currentUserRole={user.role}
          certifications={certifications}
          initialRequirements={requirements.map((r) => r.certificationId)}
          certificationsByAdmin={certificationsByAdmin}
          sessionTypes={sessionTypes}
          upcomingSessions={upcomingSessions}
          consentSettings={consentSettings}
          privacyPublished={privacy !== null}
        />
    </div>
  );
}
