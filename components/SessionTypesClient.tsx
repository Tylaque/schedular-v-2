"use client";

import { useState } from "react";
import { Plus, Pencil, Trash2, Check, X, RefreshCw } from "lucide-react";
import {
  createSessionTypeAction,
  updateSessionTypeAction,
  deleteSessionTypeAction,
  reactivateSessionTypeAction,
} from "@/lib/actions";
import type { SessionTypeRecord } from "@/lib/data/session-types";
import ChoiceDialog from "@/components/shared/ChoiceDialog";
import SessionTypeDefaultsPanel from "@/components/SessionTypeDefaultsPanel";

type Classification = "STANDARD" | "FEEDBACK";

const CLASSIFICATION_OPTIONS: { value: Classification; label: string; hint: string }[] = [
  { value: "STANDARD", label: "Standard", hint: "Participants see the interviewer's name" },
  { value: "FEEDBACK", label: "Feedback", hint: "Participants don't see the interviewer's name" },
];

const FIELD = "w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white dark:border-gray-600 dark:bg-gray-800";
const CARD = "rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900";
const byName = (a: SessionTypeRecord, b: SessionTypeRecord) => a.name.localeCompare(b.name);
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

function TypeDetails({ type }: { type: SessionTypeRecord }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-gray-900 break-words dark:text-gray-50">{type.name}</h2>
        <span className={`inline-flex items-center text-xs font-medium rounded-full px-2.5 py-0.5 ${
          type.classification === "FEEDBACK"
            ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
            : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400"
        }`}>
          {CLASSIFICATION_OPTIONS.find((o) => o.value === type.classification)?.label}
        </span>
      </div>
      {type.description && <p className="mt-0.5 text-sm text-gray-600 break-words dark:text-gray-400">{type.description}</p>}
    </div>
  );
}

export default function SessionTypesClient({
  sessionTypes,
  certifications,
}: {
  sessionTypes: SessionTypeRecord[];
  certifications: { id: string; name: string }[];
}) {
  const [allItems, setAllItems] = useState(sessionTypes);
  const items = allItems.filter((c) => c.isActive);
  const deactivated = allItems.filter((c) => !c.isActive);
  const change = (id: string, part: Partial<SessionTypeRecord>) => setAllItems((prev) => prev.map((c) => (c.id === id ? { ...c, ...part } : c)));
  const [showDeactivated, setShowDeactivated] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const [createName, setCreateName] = useState("");
  const [createDesc, setCreateDesc] = useState("");
  const [createClass, setCreateClass] = useState<Classification>("STANDARD");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editClass, setEditClass] = useState<Classification>("STANDARD");
  const [privacyChange, setPrivacyChange] = useState<{ projects: number; sessions: number } | null>(null);

  function showError(err: unknown, fallback: string) {
    const reason =
      typeof err === "object" && err !== null && "reason" in err
        ? String((err as { reason: string }).reason)
        : "";
    setMsg({ type: "err", text: reason || fallback });
  }

  async function handleCreate() {
    setSaving(true);
    setMsg(null);
    try {
      const result = await createSessionTypeAction(createName, createDesc, createClass);
      if (result.ok) {
        const newItem: SessionTypeRecord = { ...result, classification: result.classification as Classification, defaults: null };
        setAllItems((prev) => [...prev, newItem].sort(byName));
        setCreateName("");
        setCreateDesc("");
        setCreateClass("STANDARD");
        setMsg({ type: "ok", text: "Session type added." });
      } else {
        setMsg({ type: "err", text: result.reason });
      }
    } catch (err) {
      showError(err, "Failed to add session type.");
    } finally {
      setSaving(false);
    }
  }

  function startEdit(item: SessionTypeRecord) {
    setEditingId(item.id);
    setEditName(item.name);
    setEditDesc(item.description);
    setEditClass(item.classification as Classification);
  }

  async function handleUpdate(privacyConfirmed = false) {
    if (!editingId) return;
    setSaving(true);
    setMsg(null);
    try {
      const result = await updateSessionTypeAction(editingId, editName, editDesc, editClass, privacyConfirmed);
      if (result.ok) {
        change(editingId, { name: result.name, description: result.description, classification: result.classification as Classification, defaults: result.defaults });
        setEditingId(null);
        setMsg({ type: "ok", text: "Session type updated." });
      } else if (result.use) {
        setPrivacyChange(result.use);
      } else {
        setMsg({ type: "err", text: result.reason });
      }
    } catch (err) {
      showError(err, "Failed to update session type.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (!window.confirm("Deactivate this session type? Historical bookings that recorded it will retain the type name.")) {
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const result = await deleteSessionTypeAction(id);
      if (result.ok) {
        change(id, { isActive: false });
        setMsg({ type: "ok", text: "Session type deactivated." });
      } else {
        setMsg({ type: "err", text: result.reason });
      }
    } catch (err) {
      showError(err, "Failed to deactivate session type.");
    } finally {
      setSaving(false);
    }
  }

  async function handleReactivate(id: string) {
    setSaving(true);
    setMsg(null);
    try {
      const result = await reactivateSessionTypeAction(id);
      if (result.ok) {
        change(id, { isActive: true });
        setMsg({ type: "ok", text: "Session type reactivated." });
      } else {
        setMsg({ type: "err", text: result.reason });
      }
    } catch (err) {
      showError(err, "Failed to reactivate session type.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {msg && (
        <div
          role={msg.type === "ok" ? "status" : "alert"}
          className={`mb-4 p-3 rounded-lg text-sm ${
            msg.type === "ok"
              ? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-900/40 dark:border-emerald-800 dark:text-emerald-300"
              : "bg-red-50 text-red-700 border border-red-200 dark:bg-red-900/40 dark:border-red-800 dark:text-red-300"
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="rounded-xl border border-gray-200 bg-white shadow-sm p-5 mb-6 dark:border-gray-700 dark:bg-gray-900">
        <h2 className="text-sm font-semibold text-gray-900 mb-3 flex items-center gap-2 dark:text-gray-50">
          <Plus className="w-4 h-4 text-gray-400" /> Add a session type
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            type="text"
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            placeholder="Session type name (e.g. Interview)"
            aria-label="Session type name"
            className="text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white dark:border-gray-600 dark:bg-gray-800"
          />
          <input
            type="text"
            value={createDesc}
            onChange={(e) => setCreateDesc(e.target.value)}
            placeholder="Short description (optional)"
            aria-label="Short description (optional)"
            className="text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white dark:border-gray-600 dark:bg-gray-800"
          />
          <select
            aria-label="Standard or Feedback"
            value={createClass}
            onChange={(e) => setCreateClass(e.target.value as Classification)}
            className="min-w-0 text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white dark:border-gray-600 dark:bg-gray-800"
          >
            {CLASSIFICATION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label} — {opt.hint}</option>
            ))}
          </select>
        </div>
        <button
          onClick={handleCreate}
          disabled={saving || !createName.trim()}
          className="mt-3 inline-flex items-center gap-1.5 bg-brand-500 hover:bg-brand-600 disabled:opacity-50 text-white text-sm font-semibold rounded-lg px-4 py-2"
        >
          <Plus className="w-4 h-4" /> Add session type
        </button>
      </div>

      <ul className="space-y-3">
        {items.map((c) => (
          <li key={c.id} className={`${CARD} overflow-hidden`}>
            {editingId === c.id ? (
              <form onSubmit={(e) => { e.preventDefault(); handleUpdate(); }} className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2">
                <input type="text" aria-label="Name" autoFocus value={editName} onChange={(e) => setEditName(e.target.value)} className={FIELD} />
                <input type="text" aria-label="Description" placeholder="Short description (optional)" value={editDesc} onChange={(e) => setEditDesc(e.target.value)} className={FIELD} />
                <select aria-label="Standard or Feedback" value={editClass} onChange={(e) => setEditClass(e.target.value as Classification)} className={`${FIELD} min-w-0`}>
                  {CLASSIFICATION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label} — {opt.hint}</option>
                  ))}
                </select>
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={saving || !editName.trim()}
                    className="inline-flex min-h-[40px] items-center gap-1 text-sm font-semibold text-white bg-brand-500 hover:bg-brand-600 disabled:opacity-50 rounded-lg px-3"
                  >
                    <Check aria-hidden="true" className="w-4 h-4" /> Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="inline-flex min-h-[40px] items-center gap-1 text-sm text-gray-500 hover:text-gray-700 px-2 dark:text-gray-400 dark:hover:text-gray-200"
                  >
                    <X aria-hidden="true" className="w-4 h-4" /> Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex items-start gap-2 p-4">
                <TypeDetails type={c} />
                <div className="-my-1.5 -mr-2 flex shrink-0 items-center">
                  <button
                    onClick={() => startEdit(c)}
                    aria-label={`Edit ${c.name}`}
                    title="Edit"
                    className="grid h-10 w-10 place-items-center text-gray-500 hover:text-gray-700 rounded-lg hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-200 dark:hover:bg-gray-800"
                  >
                    <Pencil aria-hidden="true" className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleDelete(c.id)}
                    aria-label={`Deactivate ${c.name}`}
                    title="Deactivate"
                    className="grid h-10 w-10 place-items-center text-red-500 hover:text-red-700 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/30"
                  >
                    <Trash2 aria-hidden="true" className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
            <SessionTypeDefaultsPanel type={c} certifications={certifications} onSaved={(defaults) => change(c.id, { defaults })} />
          </li>
        ))}
        {items.length === 0 && (
          <li className={`${CARD} px-4 py-8 text-center text-sm text-gray-500 dark:text-gray-400`}>No session types yet. Add the first one above.</li>
        )}
      </ul>

      {deactivated.length > 0 && (
        <div className="mt-6">
          <button
            onClick={() => setShowDeactivated(!showDeactivated)}
            aria-expanded={showDeactivated}
            className="text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 flex items-center gap-1 mb-3"
          >
            {showDeactivated ? "Hide" : "Show"} deactivated ({deactivated.length})
          </button>
          {showDeactivated && (
            <ul className="space-y-3">
              {deactivated.map((c) => (
                <li key={c.id} className={`${CARD} flex items-start gap-2 p-4`}>
                  <div className="flex min-w-0 flex-1 opacity-60"><TypeDetails type={c} /></div>
                  <button
                    onClick={() => handleReactivate(c.id)}
                    disabled={saving}
                    className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-emerald-600 hover:text-emerald-700 disabled:opacity-50 dark:text-emerald-400"
                  >
                    <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" /> Reactivate
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {privacyChange && (
        <ChoiceDialog
          title={editClass === "FEEDBACK" ? "Hide interviewers' names?" : "Show interviewers' names?"}
          onDismiss={() => setPrivacyChange(null)}
          choices={[
            { label: "Cancel", onChoose: () => setPrivacyChange(null) },
            { label: editClass === "FEEDBACK" ? "Change to Feedback" : "Change to Standard", primary: true, onChoose: () => { setPrivacyChange(null); handleUpdate(true); } },
          ]}
        >
          <p>
            {editClass === "FEEDBACK"
              ? "Participants will no longer see who their interviewer is, or be able to choose one. Emails already sent can't be changed."
              : "Participants will be able to see who their interviewer is, including for sessions already booked."}
          </p>
          <p className="font-medium text-gray-900 dark:text-gray-50">
            {privacyChange.projects + privacyChange.sessions === 0
              ? "No projects or upcoming sessions use this type yet."
              : `This takes effect straight away in ${count(privacyChange.projects, "project")} and ${count(privacyChange.sessions, "upcoming session")}.`}
          </p>
        </ChoiceDialog>
      )}
    </div>
  );
}
