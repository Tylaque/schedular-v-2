import Link from "next/link";

// Shown when a project doesn't exist or the person can't manage it. The wording
// is the same for both so it never reveals which projects exist.
export default function ProjectNotAvailable() {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16 text-center">
      <h1 className="text-xl font-bold text-gray-900 dark:text-gray-50">You can&apos;t open this project</h1>
      <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
        It may have been removed, or it may belong to someone else. If you need access, ask your organisation owner.
      </p>
      <Link
        href="/admin/projects"
        className="inline-flex items-center justify-center min-h-[44px] mt-4 px-4 text-sm font-medium text-brand-600 hover:text-brand-700 dark:text-brand-300"
      >
        Back to projects
      </Link>
    </div>
  );
}
