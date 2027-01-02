import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { listAllSessionTypes, ensureSeedSessionTypes } from "@/lib/data/session-types";
import { listCertifications } from "@/lib/data/certifications";
import SessionTypesClient from "@/components/SessionTypesClient";

export const dynamic = "force-dynamic";

export default async function SessionTypesPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/auth/signin");
  }

  const role = (session.user as any)?.role;
  if (role !== "org_owner") {
    redirect("/admin/projects");
  }

  // Ensure the three starting session types exist
  await ensureSeedSessionTypes();
  const [sessionTypes, certifications] = await Promise.all([listAllSessionTypes(), listCertifications()]);

  return (
    <div className="max-w-4xl mx-auto p-6">
      <h1 className="text-xl font-bold text-gray-900 mb-1 dark:text-gray-50">Session Types</h1>
      <p className="text-sm text-gray-500 mb-6 dark:text-gray-400">
        The kinds of session you run. Each type can hold default settings, which are filled in when someone chooses it for a project.
      </p>
      <SessionTypesClient sessionTypes={sessionTypes} certifications={certifications} />
    </div>
  );
}
