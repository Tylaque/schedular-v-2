"use client";

import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { useEffect } from "react";
import { openSubject, writeSubject, type DocNode } from "@/lib/email-document";
import type { EmailField } from "@/lib/email-fields";
import { subjectExtensions } from "./extensions";
import { useAtMenu } from "./FieldMenu";

/** One line of text with field chips. Remount (via `key`) to load a new value. */
export default function SubjectBox({ value, fields, labelFor, onChange, onFocus, onReady }: {
  value: string;
  fields: EmailField[];
  labelFor: (key: string) => string;
  onChange: (subject: string) => void;
  onFocus: () => void;
  onReady: (editor: Editor | null) => void;
}) {
  const at = useAtMenu(fields);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: subjectExtensions({
      labelFor,
      isAvailable: (key) => fields.some((f) => f.key === key),
      suggestion: at.suggestion,
    }),
    content: openSubject(value),
    editorProps: { attributes: { role: "textbox", "aria-label": "Subject" } },
    onUpdate: ({ editor }) => onChange(writeSubject(editor.getJSON() as DocNode)),
    onFocus,
    onBlur: at.close,
  });

  useEffect(() => {
    onReady(editor);
    return () => onReady(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  return (
    <div className="email-subject rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-within:border-brand-500 focus-within:ring-1 focus-within:ring-brand-500">
      <EditorContent editor={editor} />
      {at.menu}
    </div>
  );
}
