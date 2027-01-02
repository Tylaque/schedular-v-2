"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { FolderOpen } from "lucide-react";
import { useRouter } from "next/navigation";
import { restoreProjectAction } from "@/lib/actions";
import ProjectBadge from "@/components/ProjectBadge";
import type { LogoInfo } from "@/lib/logo";
import { cardTitleStyle, bodyTextStyle, metaTextStyle, secondaryButton } from "@/lib/design-tokens";

type DeletedProject = {
  id: string;
  name: string;
  company: string;
  initials: string;
  color: string;
  logo: LogoInfo | null;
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
        <div className="project-card project-card-static flex flex-col items-center py-12 text-center">
          <FolderOpen className="h-10 w-10 dt-text-muted" aria-hidden="true" />
          <h2 className="mt-4 dt-text-primary" style={{ ...cardTitleStyle, color: undefined }}>
            Nothing here right now
          </h2>
          <p className="mt-1 mb-5 max-w-sm dt-text-secondary" style={{ ...bodyTextStyle, color: undefined }}>
            If you delete a project, it will wait here so you can bring it back.
          </p>
          <Link href="/admin/projects" style={secondaryButton} className="dt-btn-secondary min-h-[44px]">
            Go to projects
          </Link>
        </div>
      ) : (
        <ul className="space-y-3">
          {projects.map((p) => (
            <li
              key={p.id}
              className="project-card project-card-static flex flex-wrap items-center gap-4"
            >
              <ProjectBadge initials={p.initials} color={p.color} logo={p.logo} />
              <div className="min-w-0 flex-1 basis-40">
                <h2 className="break-words dt-text-primary" style={{ ...cardTitleStyle, color: undefined }}>{p.name}</h2>
                <p className="mt-0.5 dt-text-secondary" style={{ ...bodyTextStyle, color: undefined }}>{p.company}</p>
                <p className="mt-2 dt-text-secondary" style={{ ...metaTextStyle, color: undefined }}>
                  Deleted {p.deletedOn} by {p.deletedByName} · {plural(p.bookings, "booking")} and{" "}
                  {plural(p.participants, "participant")} kept
                </p>
              </div>
              <button
                type="button"
                onClick={() => restore(p)}
                disabled={restoringId !== null}
                aria-label={`Restore ${p.name}`}
                style={secondaryButton}
                className="dt-btn-secondary min-h-[44px] disabled:opacity-60"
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
