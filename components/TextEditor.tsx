"use client";

import { useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import Toolbar from "@/components/email-editor/Toolbar";
import { bodyExtensions } from "@/components/email-editor/extensions";
import { cleanPastedHtml } from "@/components/email-editor/paste";
import { writeTemplate, type DocNode } from "@/lib/email-document";

const NO_FIELDS = { labelFor: (key: string) => key, isAvailable: () => true };

/** The email editor without the email-only parts. `html` is only read when it first opens. */
export default function TextEditor({ html, label, onChange }: { html: string; label: string; onChange: (html: string) => void }) {
  const [initial] = useState(html);
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: bodyExtensions(NO_FIELDS),
    content: initial,
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": "true", "aria-label": label },
      transformPastedHTML: cleanPastedHtml,
    },
    onUpdate: ({ editor }) => onChange(writeTemplate(editor.getJSON() as DocNode, null)),
  });
  return (
    <div className="overflow-hidden rounded-lg border border-gray-300 dark:border-gray-600">
      <Toolbar plain editor={editor} />
      <div className="email-page text-page bg-white px-4 py-1">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
