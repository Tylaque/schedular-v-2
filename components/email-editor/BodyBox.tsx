"use client";

import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { useEffect } from "react";
import { writeTemplate, type DocNode, type Wrapper } from "@/lib/email-document";
import type { EmailField } from "@/lib/email-fields";
import { bodyExtensions } from "./extensions";
import { useAtMenu } from "./FieldMenu";
import { cleanPastedHtml } from "./paste";

/** The page you type the email on. Remount (via `key`) to load a new document. */
export default function BodyBox({ doc, wrapper, fields, labelFor, onChange, onFocus, onReady }: {
  doc: DocNode;
  wrapper: Wrapper;
  fields: EmailField[];
  labelFor: (key: string) => string;
  onChange: (bodyHtml: string) => void;
  onFocus: () => void;
  onReady: (editor: Editor | null) => void;
}) {
  const at = useAtMenu(fields);
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: bodyExtensions({
      labelFor,
      isAvailable: (key) => fields.some((f) => f.key === key),
      suggestion: at.suggestion,
    }),
    content: doc,
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": "true", "aria-label": "Message" },
      transformPastedHTML: cleanPastedHtml,
    },
    onUpdate: ({ editor }) => onChange(writeTemplate(editor.getJSON() as DocNode, wrapper)),
    onFocus,
    onBlur: at.close,
  });

  useEffect(() => {
    onReady(editor);
    return () => onReady(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  return (
    <div className="email-page bg-white px-6 py-6">
      <EditorContent editor={editor} />
      {at.menu}
    </div>
  );
}
