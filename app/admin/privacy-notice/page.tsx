import { redirect } from "next/navigation";
import { auth } from "@/auth";
import PrivacyNoticeEditor from "@/components/PrivacyNoticeEditor";
import { getPrivacyDraft, getPublishedPrivacy } from "@/lib/data/consent";

export const dynamic = "force-dynamic";

export default async function PrivacyNoticePage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin");
  if ((session.user as { role?: string }).role !== "org_owner") redirect("/admin/projects");

  const [draft, live] = await Promise.all([getPrivacyDraft(), getPublishedPrivacy()]);
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6">
      <h1 className="text-xl font-bold text-gray-900 dark:text-gray-50">Privacy notice</h1>
      <p className="mb-6 mt-1 text-sm text-gray-500 dark:text-gray-400">
        Tells people booking how you use their information. One notice is used for every project.
      </p>
      <PrivacyNoticeEditor
        draft={draft}
        live={live && {
          version: live.version,
          when: (live.publishedAt ?? new Date()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
          sameAsDraft: live.summary === draft.summary && live.bodyHtml === draft.bodyHtml && live.contactEmail === draft.contactEmail,
        }}
      />
    </div>
  );
}
