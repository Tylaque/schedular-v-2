"use client";

import { useEffect, useRef } from "react";

type Choice = { label: string; onChoose: () => void; primary?: boolean };

/**
 * A question with two or more answers. The first answer has the keyboard focus.
 * Closing it any other way (Escape) chooses nothing and calls onDismiss.
 */
export default function ChoiceDialog({ title, children, choices, onDismiss }: {
  title: string; children: React.ReactNode; choices: Choice[]; onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const chosen = useRef<Choice | null>(null);

  useEffect(() => {
    // A native modal dialog keeps keyboard focus inside and gives it back when it closes.
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    // Otherwise a long list that scrolls would get the focus.
    first.current?.focus();
  }, []);

  return (
    <dialog
      ref={dialog}
      onClose={() => (chosen.current ? chosen.current.onChoose() : onDismiss())}
      aria-labelledby="choice-title"
      aria-describedby="choice-text"
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-gray-200 bg-white p-6 text-left shadow-xl backdrop:bg-black/50 dark:border-gray-700 dark:bg-gray-900"
    >
      <h2 id="choice-title" className="text-lg font-bold text-gray-900 break-words dark:text-gray-50">{title}</h2>
      <div id="choice-text" className="mt-3 space-y-3 text-sm text-gray-600 dark:text-gray-300">{children}</div>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-end">
        {choices.map((choice, i) => (
          <button
            key={choice.label}
            type="button"
            ref={i === 0 ? first : undefined}
            onClick={() => { chosen.current = choice; dialog.current?.close(); }}
            className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold ${
              choice.primary
                ? "bg-brand-500 text-white hover:bg-brand-600"
                : "border border-gray-300 text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
            }`}
          >
            {choice.label}
          </button>
        ))}
      </div>
    </dialog>
  );
}
