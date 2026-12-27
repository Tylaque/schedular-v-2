import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";

import AvailabilityRangePicker from "@/components/AvailabilityRangePicker";

export const dynamic = "force-dynamic";

export default async function MyAvailabilityPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/auth/signin");
  }

  const role = (session.user as any)?.role;

  // Get the admin's assigned projects with their durations
  const adminProjects = await db.projectAdmin.findMany({
    where: { adminId: session.user.id, project: { deletedAt: null } },
    select: {
      project: {
        select: {
          id: true,
          name: true,
          durationMinutes: true,
        },
      },
    },
  });

  const projects = adminProjects.map((pa) => ({
    id: pa.project.id,
    name: pa.project.name,
    durationMinutes: pa.project.durationMinutes,
  }));

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
        <AvailabilityRangePicker
          projects={projects}
        />
      </div>
  );
}
