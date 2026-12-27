"use client";

import { useMemo, useRef, useState } from "react";
import type { SuggestionProps } from "@tiptap/suggestion";
import type { EmailField, FieldGroup } from "@/lib/email-fields";
import type { FieldSuggestion } from "./extensions";

const GROUPS: FieldGroup[] = ["Person", "Session", "Links", "Company"];

export function matchFields(fields: EmailField[], query: string): EmailField[] {
  const q = query.trim().toLowerCase();
  const hits = q ? fields.filter((f) => f.label.toLowerCase().includes(q)) : fields;
  return GROUPS.flatMap((group) => hits.filter((f) => f.group === group));
}

export function FieldList({ fields, active, onPick }: {
  fields: EmailField[];
  active?: number;
  onPick: (field: EmailField) => void;
}) {
  return (
    <div role="listbox" aria-label="Fields" className="max-h-72 overflow-y-auto p-1">
      {fields.map((f, i) => (
        <div key={f.key}>
          {f.group !== fields[i - 1]?.group && (
            <div className="px-2 pt-2 pb-1 text-xs font-semibold text-gray-500 dark:text-gray-400">{f.group}</div>
          )}
          <button
            type="button"
            role="option"
            aria-selected={i === active}
            ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
            // Keep the cursor where the field should go.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(f)}
            className={`flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm text-gray-800 hover:bg-brand-50 dark:text-gray-100 dark:hover:bg-gray-800 ${i === active ? "bg-brand-50 dark:bg-gray-800" : ""}`}
          >
            <span>{f.label}</span>
            <span className="truncate text-xs text-gray-500 dark:text-gray-400">{f.sample}</span>
          </button>
        </div>
      ))}
      {fields.length === 0 && <p className="px-2 py-3 text-sm text-gray-500 dark:text-gray-400">No matching fields.</p>}
    </div>
  );
}

export const MENU_CLASS =
  "w-80 rounded-lg border border-gray-200 bg-white shadow-lg dark:border-gray-700 dark:bg-gray-900";

type AtState = { props: SuggestionProps<EmailField, EmailField>; index: number };

/** The menu that opens when "@" is typed. Give `suggestion` to an editor and render `menu`. */
export function useAtMenu(fields: EmailField[]) {
  const [state, setState] = useState<AtState | null>(null);
  const stateRef = useRef<AtState | null>(null);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;

  const update = (next: AtState | null) => {
    stateRef.current = next;
    setState(next);
  };
  const updateRef = useRef(update);

  const suggestion = useMemo<FieldSuggestion>(() => ({
    items: ({ query }) => matchFields(fieldsRef.current, query),
    render: () => ({
      onStart: (props) => updateRef.current({ props, index: 0 }),
      onUpdate: (props) => updateRef.current({ props, index: 0 }),
      onExit: () => updateRef.current(null),
      onKeyDown: ({ event }) => {
        const current = stateRef.current;
        if (!current || !current.props.items.length) return false;
        const { items } = current.props;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const step = event.key === "ArrowDown" ? 1 : items.length - 1;
          updateRef.current({ ...current, index: (current.index + step) % items.length });
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          current.props.command(items[current.index]);
          return true;
        }
        if (event.key === "Escape") {
          updateRef.current(null);
          return true;
        }
        return false;
      },
    }),
  }), []);

  const rect = state?.props.items.length ? state.props.clientRect?.() : null;
  const menu = state && rect ? (
    <div
      className={`fixed z-50 ${MENU_CLASS}`}
      style={{
        left: Math.min(rect.left, window.innerWidth - 336),
        ...(rect.bottom + 300 > window.innerHeight
          ? { bottom: window.innerHeight - rect.top + 4 }
          : { top: rect.bottom + 4 }),
      }}
    >
      <FieldList fields={state.props.items} active={state.index} onPick={(f) => state.props.command(f)} />
    </div>
  ) : null;

  return { suggestion, menu, close: () => updateRef.current(null) };
}
