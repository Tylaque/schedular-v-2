"use client";

import { useEffect, useRef, useState } from "react";
import { deleteProjectAction, previewProjectDeletionAction } from "@/lib/actions";
import { projectNameMatches } from "@/lib/project-name-match";

type Failure = { reason: string; upcoming?: number };

function failureMessage({ reason, upcoming = 0 }: Failure): string {
  switch (reason) {
    case "upcoming_bookings":
      return `This project has ${upcoming} upcoming ${upcoming === 1 ? "booking" : "bookings"}, so it can't be deleted. Cancel ${upcoming === 1 ? "it" : "them"} or wait until ${upcoming === 1 ? "it has" : "they have"} finished, then try again.`;
    case "name_mismatch":
      return "That doesn't match the project name. Please check it and try again.";
    case "demo_project":
      return "This is the built-in demo project, so it can't be deleted.";
    case "not_found":
      return "This project has already been deleted.";
    case "unauthorized":
      return "Only the organisation owner can delete projects.";
    default:
      return "Something went wrong and the project was not deleted. Please try again.";
  }
}

// Reasons that typing the name again can't fix.
const BLOCKING = new Set(["upcoming_bookings", "demo_project", "not_found", "unauthorized"]);

export default function DeleteProjectDialog({
  project,
  onClose,
  onDeleted,
}: {
  project: { id: string; name: string };
  onClose: () => void;
  onDeleted: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [checking, setChecking] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);

  useEffect(() => {
    // A native modal dialog keeps keyboard focus inside, closes on Escape and
    // returns focus to the Delete button.
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    let current = true;
    previewProjectDeletionAction(project.id)
      .then((check) => { if (current && !check.ok) setFailure(check); })
      .catch(() => { if (current) setFailure({ reason: "error" }); })
      .finally(() => { if (current) setChecking(false); });
    return () => { current = false; };
  }, [project.id]);

  const blocked = failure !== null && BLOCKING.has(failure.reason);
  const matches = projectNameMatches(typed, project.name);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!matches || deleting) return;
    setDeleting(true);
    setFailure(null);
    try {
      const result = await deleteProjectAction(project.id, typed);
      if (result.ok) {
        onDeleted();
        return;
      }
      setFailure(result);
    } catch {
      setFailure({ reason: "error" });
    }
    setDeleting(false);
  }

  const secondaryButton =
    "min-h-[44px] px-4 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800";

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onCancel={(e) => { if (deleting) e.preventDefault(); }}
      aria-labelledby="delete-project-title"
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-gray-200 bg-white p-6 text-left shadow-xl backdrop:bg-black/50 dark:border-gray-700 dark:bg-gray-900"
    >
      <h2 id="delete-project-title" className="text-lg font-bold text-gray-900 break-words dark:text-gray-50">
        Delete “{project.name}”?
      </h2>

      {!blocked && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600 dark:text-gray-300">
          <li>It disappears from your projects, and its booking links stop working.</li>
          <li>It stops sending emails.</li>
          <li>Nothing is erased. You can restore it from Deleted projects.</li>
        </ul>
      )}

      <div role="alert">
        {failure && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/40 dark:text-red-300">
            {failureMessage(failure)}
          </p>
        )}
      </div>

      {blocked ? (
        <div className="mt-5 flex justify-end">
          <button type="button" autoFocus className={secondaryButton} onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-4">
          <label htmlFor="delete-project-name" className="block text-sm text-gray-700 dark:text-gray-200">
            To confirm, type the project name: <strong className="break-words">{project.name}</strong>
          </label>
          <input
            id="delete-project-name"
            autoFocus
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="mt-2 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-50"
          />
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <button type="button" disabled={deleting} className={secondaryButton} onClick={() => dialogRef.current?.close()}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={!matches || deleting || checking}
              className="min-h-[44px] px-4 rounded-lg bg-red-600 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500 dark:disabled:bg-gray-700 dark:disabled:text-gray-400"
            >
              {deleting ? "Deleting…" : "Delete project"}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
