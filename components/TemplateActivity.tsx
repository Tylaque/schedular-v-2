import type { NotificationLog } from "@prisma/client";

type Version = { id: string; version: number; subject: string; isActive: boolean; createdAt: Date };

const STATUS_LABELS: Record<string, string> = { sent: "Sent", failed: "Failed", test: "Test (log only)" };
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Earlier versions and recent sends, shown beside the editor. */
export default function TemplateActivity({ currentId, history, logs }: {
  currentId: string;
  history: Version[];
  logs: Pick<NotificationLog, "id" | "recipientEmail" | "status" | "createdAt">[];
}) {
  const box = "rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900";
  const summary = "cursor-pointer text-sm font-semibold text-gray-900 dark:text-gray-50";
  return (
    <>
      <details className={box}>
        <summary className={summary}>History ({history.length})</summary>
        <ul className="mt-3 max-h-60 space-y-3 overflow-y-auto text-sm">
          {history.map((h) => (
            <li key={h.id}>
              <span className="font-medium text-gray-800 dark:text-gray-100">
                Version {h.version}{h.isActive ? " · live" : ""}{h.id === currentId ? " · open now" : ""}
              </span>
              <span className="block text-xs text-gray-500 dark:text-gray-400">Saved {day(h.createdAt)}</span>
            </li>
          ))}
        </ul>
      </details>
      {logs.length > 0 && (
        <details className={box}>
          <summary className={summary}>Recent sends ({logs.length})</summary>
          <ul className="mt-3 max-h-60 space-y-3 overflow-y-auto text-sm">
            {logs.map((l) => (
              <li key={l.id}>
                <span className="block truncate text-gray-800 dark:text-gray-100">{l.recipientEmail}</span>
                <span className="text-xs text-gray-500 dark:text-gray-400">{STATUS_LABELS[l.status] ?? l.status} · {day(l.createdAt)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
