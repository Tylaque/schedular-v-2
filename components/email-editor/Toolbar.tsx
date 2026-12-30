"use client";

import { useEffect, useRef, useState } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { Bold, CalendarPlus, Eye, Heading, Italic, Link2, List, MousePointerClick, PencilLine, Plus } from "lucide-react";
import { LINK_STYLE, type DocNode } from "@/lib/email-document";
import type { EmailField } from "@/lib/email-fields";
import { buttonNode } from "@/lib/email-starters";
import { FieldList, MENU_CLASS, matchFields } from "./FieldMenu";

type Panel = { kind: "link" | "button"; editing: boolean; askText: boolean; text: string; href: string };

const OTHER = "other";

/** Adds a whole block below the paragraph being edited, or in place of an empty one. */
function insertBlock(editor: Editor, node: DocNode) {
  const { $to } = editor.state.selection;
  const depth = Math.min($to.depth, 1);
  const current = depth ? $to.node(1) : null;
  const replace = current?.type.name === "paragraph" && current.content.size === 0;
  const range = depth
    ? { from: replace ? $to.before(1) : $to.after(1), to: $to.after(1) }
    : { from: $to.pos, to: $to.pos };
  const atEnd = range.to >= editor.state.doc.content.size;
  // Leave somewhere to keep typing.
  editor.chain().focus().insertContentAt(range, atEnd ? [node, { type: "paragraph" }] : [node]).run();
}

function normaliseAddress(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(v)) return v;
  if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return `mailto:${v}`;
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  try {
    const url = new URL(withScheme);
    return url.hostname.includes(".") && !/\s/.test(v) ? withScheme : null;
  } catch {
    return null;
  }
}

const nothing = () => {};

export default function Toolbar({
  editor, plain = false, fields = [], linkFields = [], labelFor = String, card = null, target = "message", onInsertField = nothing, preview = false, onPreview = nothing,
}: {
  editor: Editor | null;
  /** Ordinary text rather than an email: headings, but no fields, buttons or preview. */
  plain?: boolean;
  fields?: EmailField[];
  linkFields?: string[];
  labelFor?: (key: string) => string;
  card?: DocNode | null;
  target?: "subject" | "message";
  onInsertField?: (key: string) => void;
  preview?: boolean;
  onPreview?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor) return null;
      const { selection } = editor.state;
      const node = selection instanceof NodeSelection ? selection.node : null;
      return {
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        list: editor.isActive("bulletList"),
        heading: editor.isActive("heading"),
        link: editor.isActive("link"),
        inCard: editor.isActive("detailsCard"),
        buttonAt: node?.type.name === "emailButton" ? selection.from : null,
      };
    },
  });

  // Clicking a button in the message opens its settings.
  const buttonAt = state?.buttonAt ?? null;
  useEffect(() => {
    if (buttonAt !== null && editor) {
      const { label, href } = editor.getAttributes("emailButton");
      setPanel({ kind: "button", editing: true, askText: true, text: label, href });
    } else {
      setPanel((current) => (current?.kind === "button" && current.editing ? null : current));
    }
  }, [buttonAt, editor]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const off = !editor || preview;

  function openLink() {
    if (!editor) return;
    if (editor.isActive("link")) {
      editor.chain().focus().extendMarkRange("link").run();
      setPanel({ kind: "link", editing: true, askText: false, text: "", href: editor.getAttributes("link").href });
    } else {
      setPanel({ kind: "link", editing: false, askText: editor.state.selection.empty, text: "", href: "" });
    }
  }

  function apply(text: string, href: string) {
    if (!editor || !panel) return;
    if (panel.kind === "button") {
      if (panel.editing) {
        editor.commands.updateAttributes("emailButton", { label: text, href });
        const after = editor.state.selection.to;
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(after))));
      } else {
        insertBlock(editor, buttonNode(text, href));
      }
    } else if (panel.askText) {
      editor.chain().focus().insertContent({
        type: "text", text, marks: [{ type: "link", attrs: { href, style: LINK_STYLE } }],
      }).run();
    } else {
      const style = panel.editing ? editor.getAttributes("link").style : LINK_STYLE;
      editor.chain().focus().setMark("link", { href, style }).run();
    }
    setPanel(null);
  }

  function remove() {
    if (!editor || !panel) return;
    if (panel.kind === "button") editor.chain().focus().deleteSelection().run();
    else editor.chain().focus().unsetMark("link").run();
    setPanel(null);
  }

  return (
    <div className="border-b border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900">
      <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-1 px-2 py-2">
        <Tool label="Bold" active={state?.bold} disabled={off} onClick={() => editor!.chain().focus().toggleMark("bold").run()}><Bold className="h-4 w-4" /></Tool>
        <Tool label="Italic" active={state?.italic} disabled={off} onClick={() => editor!.chain().focus().toggleMark("italic").run()}><Italic className="h-4 w-4" /></Tool>
        {plain && <Tool label="Heading" active={state?.heading} disabled={off || state?.list} onClick={() => editor!.chain().focus().toggleNode("heading", "paragraph").run()}><Heading className="h-4 w-4" /></Tool>}
        <Tool label="Bulleted list" active={state?.list} disabled={off || state?.inCard} onClick={() => editor!.chain().focus().toggleList("bulletList", "listItem").run()}><List className="h-4 w-4" /></Tool>
        <Tool label="Link" text active={state?.link} disabled={off} onClick={openLink}><Link2 className="h-4 w-4" /></Tool>
        {!plain && <Tool label="Button" text disabled={off} onClick={() => setPanel({ kind: "button", editing: false, askText: true, text: "", href: "" })}><MousePointerClick className="h-4 w-4" /></Tool>}
        {!plain && <div ref={menuRef} className="relative">
          <Tool label="Insert field" text active={menuOpen} disabled={off} onClick={() => { setQuery(""); setMenuOpen(!menuOpen); }}><Plus className="h-4 w-4" /></Tool>
          {menuOpen && !off && (
            <div className={`absolute left-0 top-full z-40 mt-1 ${MENU_CLASS}`} onKeyDown={(e) => { if (e.key === "Escape") setMenuOpen(false); }}>
              <div className="border-b border-gray-200 p-2 dark:border-gray-700">
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    const first = matchFields(fields, query)[0];
                    if (e.key === "Enter" && first) { e.preventDefault(); onInsertField(first.key); setMenuOpen(false); }
                  }}
                  aria-label="Search fields"
                  placeholder="Search fields"
                  className="w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                />
                <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">Adds to the {target}. You can also type @ while writing.</p>
              </div>
              <FieldList fields={matchFields(fields, query)} onPick={(f) => { onInsertField(f.key); setMenuOpen(false); }} />
            </div>
          )}
        </div>}
        {card && (
          <Tool
            label={state?.inCard ? "Remove session details" : "Session details"}
            text
            disabled={off}
            onClick={() => (state?.inCard ? editor!.chain().focus().deleteNode("detailsCard").run() : insertBlock(editor!, card))}
          >
            <CalendarPlus className="h-4 w-4" />
          </Tool>
        )}
        {!plain && <button
          type="button"
          aria-pressed={preview}
          onClick={() => { setPanel(null); setMenuOpen(false); onPreview(); }}
          className={`ml-auto flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium ${preview ? "border-brand-500 bg-brand-500 text-white" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"}`}
        >
          {preview ? <PencilLine className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          {preview ? "Back to editing" : "Preview"}
        </button>}
      </div>
      {panel && !off && (
        <LinkPanel
          key={`${panel.kind}-${panel.editing}-${buttonAt}`}
          panel={panel}
          linkFields={linkFields}
          labelFor={labelFor}
          onApply={apply}
          onRemove={remove}
          onCancel={() => { setPanel(null); editor?.commands.focus(); }}
        />
      )}
    </div>
  );
}

function Tool({ label, text, active, disabled, onClick, children }: {
  label: string;
  text?: boolean;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active ?? undefined}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium disabled:opacity-40 ${active ? "bg-brand-100 text-brand-700" : "text-gray-700 enabled:hover:bg-gray-200 dark:text-gray-200 dark:enabled:hover:bg-gray-800"}`}
    >
      {children}
      {text && <span>{label}</span>}
    </button>
  );
}

function LinkPanel({ panel, linkFields, labelFor, onApply, onRemove, onCancel }: {
  panel: Panel;
  linkFields: string[];
  labelFor: (key: string) => string;
  onApply: (text: string, href: string) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const current = /^\{\{(\w+)\}\}$/.exec(panel.href)?.[1];
  // Keep offering a destination the template already uses.
  const options = current && !linkFields.includes(current) ? [current, ...linkFields] : linkFields;
  const [text, setText] = useState(panel.text);
  const [dest, setDest] = useState(current ?? (panel.href || !options.length ? OTHER : options[0]));
  const [address, setAddress] = useState(current ? "" : panel.href);
  const [error, setError] = useState<string | null>(null);
  const input = "rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100";

  function submit() {
    if (panel.askText && !text.trim()) return setError(panel.kind === "button" ? "Type the words to show on the button." : "Type the words to show for the link.");
    const href = dest === OTHER ? normaliseAddress(address) : `{{${dest}}}`;
    if (!href) return setError("Enter a full web address, such as www.example.com.");
    onApply(text.trim(), href);
  }

  return (
    <div
      role="group"
      aria-label={panel.kind === "button" ? "Button settings" : "Link settings"}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") { e.preventDefault(); submit(); }
        if (e.key === "Escape") onCancel();
      }}
      className="flex flex-wrap items-end gap-3 border-t border-gray-200 px-3 py-3 dark:border-gray-700"
    >
      {panel.askText && (
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600 dark:text-gray-300">
          {panel.kind === "button" ? "Button text" : "Link text"}
          <input autoFocus={!panel.editing} value={text} onChange={(e) => setText(e.target.value)} className={input} />
        </label>
      )}
      <label className="flex flex-col gap-1 text-xs font-medium text-gray-600 dark:text-gray-300">
        Goes to
        <select value={dest} onChange={(e) => setDest(e.target.value)} className={input}>
          {options.map((key) => <option key={key} value={key}>{labelFor(key)}</option>)}
          <option value={OTHER}>Another web address</option>
        </select>
      </label>
      {dest === OTHER && (
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600 dark:text-gray-300">
          Web address
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="www.example.com" className={input} />
        </label>
      )}
      <button type="button" onClick={submit} className="rounded-md bg-brand-500 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-600">
        {panel.editing ? "Update" : panel.kind === "button" ? "Add button" : "Add link"}
      </button>
      {panel.editing && (
        <button type="button" onClick={onRemove} className="rounded-md px-2 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/40">Remove</button>
      )}
      <button type="button" onClick={onCancel} className="rounded-md px-2 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-800">Cancel</button>
      {error && <p role="alert" className="w-full text-sm text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}
