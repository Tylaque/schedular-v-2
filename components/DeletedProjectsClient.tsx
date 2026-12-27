"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { restoreProjectAction } from "@/lib/actions";
import ProjectBadge from "@/components/ProjectBadge";

type DeletedProject = {
  id: string;
  name: string;
  company: string;
  initials: string;
  color: string;
  deletedOn: string;
  deletedByName: string;
  bookings: number;
  participants: number;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export default function DeletedProjectsClient({ projects }: { projects: DeletedProject[] }) {
  const router = useRouter();
  const messageRef = useRef<HTMLParagraphElement>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function restore(project: DeletedProject) {
    setRestoringId(project.id);
    let next = { ok: false, text: `“${project.name}” could not be restored. Please try again.` };
    try {
      const result = await restoreProjectAction(project.id);
      if (result.ok) next = { ok: true, text: `“${project.name}” is back in your projects.` };
      else if (result.reason === "not_found") next = { ok: false, text: `“${project.name}” has already been restored.` };
      else next = { ok: false, text: "Only the organisation owner can restore projects." };
    } catch {
      // keep the default message
    }
    setMessage(next);
    setRestoringId(null);
    router.refresh();
    // The Restore button is about to disappear, so move focus to the result.
    messageRef.current?.focus();
  }

  return (
    <>
      <p
        ref={messageRef}
        tabIndex={-1}
        role="status"
        className={
          message
            ? `mb-4 rounded-lg border p-3 text-sm ${
                message.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
                  : "border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/40 dark:text-red-300"
              }`
            : "sr-only"
        }
      >
        {message?.text}
      </p>

      {projects.length === 0 ? (
        <p className="py-12 text-center text-sm text-gray-600 dark:text-gray-300">There are no deleted projects.</p>
      ) : (
        <ul className="space-y-3">
          {projects.map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center gap-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-900"
            >
              <ProjectBadge initials={p.initials} color={p.color} />
              <div className="min-w-0 flex-1 basis-40">
                <h2 className="break-words text-base font-semibold text-gray-900 dark:text-gray-50">{p.name}</h2>
                <p className="text-sm text-gray-600 dark:text-gray-300">{p.company}</p>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Deleted {p.deletedOn} by {p.deletedByName}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Kept: {plural(p.bookings, "booking")}, {plural(p.participants, "participant")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => restore(p)}
                disabled={restoringId !== null}
                aria-label={`Restore ${p.name}`}
                className="min-h-[44px] rounded-lg bg-brand-500 px-4 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60"
              >
                {restoringId === p.id ? "Restoring…" : "Restore"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
