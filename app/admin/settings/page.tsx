import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import NotificationPreferencesForm from "@/components/NotificationPreferencesForm";
import MyTimezoneForm from "@/components/MyTimezoneForm";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/auth/signin");
  }

  const today = new Date().toISOString().slice(0, 10);
  const [admin, nextHours, projects] = await Promise.all([
    db.admin.findUnique({ where: { id: session.user.id }, select: { notifyOnBooking: true, timezone: true } }),
    db.adminAvailabilityRange.findFirst({
      where: { adminId: session.user.id, dateKey: { gte: today } },
      orderBy: [{ dateKey: "asc" }, { startTime: "asc" }],
      select: { dateKey: true, startTime: true, endTime: true },
    }),
    db.project.findMany({
      where: { deletedAt: null, admins: { some: { adminId: session.user.id } } },
      distinct: ["timezone"],
      select: { timezone: true },
    }),
  ]);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
      <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-50">Settings</h1>
      <p className="text-sm text-gray-500 mt-1 mb-6 dark:text-gray-400">
        Preferences for your account.
      </p>
      <MyTimezoneForm
        initial={admin?.timezone ?? null}
        nextHours={nextHours}
        projectZones={projects.map((p) => p.timezone)}
      />
      <NotificationPreferencesForm initialEnabled={admin?.notifyOnBooking ?? true} />
    </div>
  );
}
