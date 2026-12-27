// The writing box's document rules. Anything not described here (fonts, colours,
// tables, images pasted from Word) has nowhere to go and is dropped on paste.
import { Extension, Mark, Node, mergeAttributes, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Suggestion, { type SuggestionOptions } from "@tiptap/suggestion";
import { PluginKey } from "@tiptap/pm/state";
import { LINK_STYLE, LIST_ITEM_STYLE, LIST_STYLE } from "@/lib/email-document";
import { OPTIONAL_LINE_NOTES, type EmailField } from "@/lib/email-fields";

// Styles travel on private data attributes when copying inside the editor, so
// the style="" of anything pasted from elsewhere is never picked up.
const styleAttribute = (fallback: string | null = null) => ({
  default: fallback,
  parseHTML: (el: HTMLElement) => (el.hasAttribute("data-email-style") ? el.getAttribute("data-email-style") : fallback),
  renderHTML: (attrs: Record<string, any>) =>
    attrs.style == null ? {} : { style: attrs.style, "data-email-style": attrs.style },
});

const hideWhenAttribute = {
  default: null,
  parseHTML: (el: HTMLElement) => el.getAttribute("data-hide-when"),
  renderHTML: (attrs: Record<string, any>) =>
    attrs.hideWhen
      ? { "data-hide-when": attrs.hideWhen, "data-note": OPTIONAL_LINE_NOTES[attrs.hideWhen] ?? "Optional line" }
      : {},
};

const Paragraph = Node.create({
  name: "paragraph",
  priority: 1000,
  group: "block",
  content: "inline*",
  addAttributes: () => ({
    style: styleAttribute(),
    hideWhen: hideWhenAttribute,
    collapsed: { default: false, rendered: false, keepOnSplit: false },
  }),
  parseHTML: () => [{ tag: "p" }],
  renderHTML: ({ HTMLAttributes }) => ["p", HTMLAttributes, 0],
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { $from, empty } = this.editor.state.selection;
        const inCard = $from.depth > 1 && $from.node(-1).type.name === "detailsCard";
        if (!empty || !inCard || $from.parent.type.name !== "paragraph") return false;
        // Enter on an empty last line leaves the card.
        const isLast = $from.index(-1) === $from.node(-1).childCount - 1;
        if ($from.parent.content.size === 0 && isLast && $from.node(-1).childCount > 1) {
          return this.editor.chain().liftEmptyBlock().updateAttributes("paragraph", { style: null, hideWhen: null }).run();
        }
        // A line added after an optional line is a normal line.
        if ($from.parentOffset === $from.parent.content.size) {
          return this.editor.chain().splitBlock().updateAttributes("paragraph", { hideWhen: null }).run();
        }
        return false;
      },
    };
  },
});

const Heading = Node.create({
  name: "heading",
  group: "block",
  content: "inline*",
  defining: true,
  addAttributes: () => ({ style: styleAttribute("margin:0;font-size:20px;font-weight:700;color:#111827"), hideWhen: hideWhenAttribute }),
  parseHTML: () => [{ tag: "h1" }, { tag: "h2" }, { tag: "h3" }],
  renderHTML: ({ HTMLAttributes }) => ["h1", HTMLAttributes, 0],
});

const Divider = Node.create({
  name: "divider",
  group: "block",
  atom: true,
  addAttributes: () => ({ style: styleAttribute(), hideWhen: hideWhenAttribute }),
  parseHTML: () => [{ tag: "div[data-divider]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-divider": "" })],
});

const DetailsCard = Node.create({
  name: "detailsCard",
  group: "block",
  content: "(paragraph | heading | emailButton | divider)+",
  defining: true,
  addAttributes: () => ({ style: styleAttribute(), hideWhen: hideWhenAttribute }),
  parseHTML: () => [{ tag: "div[data-details-card]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-details-card": "" }), 0],
});

const EmailButton = Node.create({
  name: "emailButton",
  group: "block",
  atom: true,
  addAttributes: () => ({
    style: styleAttribute(),
    hideWhen: hideWhenAttribute,
    href: { default: "", parseHTML: (el) => el.getAttribute("data-href") ?? "", rendered: false },
    label: { default: "", parseHTML: (el) => el.textContent ?? "", rendered: false },
    linkStyle: { default: null, parseHTML: (el) => el.getAttribute("data-link-style"), rendered: false },
  }),
  parseHTML: () => [{ tag: "div[data-email-button]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "div",
    mergeAttributes(HTMLAttributes, { "data-email-button": "", "data-href": node.attrs.href, "data-link-style": node.attrs.linkStyle }),
    ["span", { style: node.attrs.linkStyle ?? "" }, node.attrs.label || "Button"],
  ],
});

const EmailLink = Mark.create({
  name: "link",
  priority: 1000,
  inclusive: false,
  addAttributes: () => ({
    href: { default: "", parseHTML: (el) => el.getAttribute("data-href") ?? el.getAttribute("href") ?? "", rendered: false },
    style: styleAttribute(LINK_STYLE),
  }),
  parseHTML: () => [
    { tag: "span[data-email-link]" },
    { tag: "a[href]", getAttrs: (el) => (/^(https?:|mailto:)/i.test((el as HTMLElement).getAttribute("href") ?? "") ? null : false) },
  ],
  // A span, so clicking a link while writing never leaves the page.
  renderHTML: ({ mark, HTMLAttributes }) => [
    "span", mergeAttributes(HTMLAttributes, { "data-email-link": "", "data-href": mark.attrs.href }), 0,
  ],
});

function createField(labelFor: (key: string) => string, isAvailable: (key: string) => boolean) {
  return Node.create({
    name: "field",
    group: "inline",
    inline: true,
    atom: true,
    addAttributes: () => ({
      name: { default: "", parseHTML: (el) => el.getAttribute("data-field") ?? "", renderHTML: (a) => ({ "data-field": a.name }) },
    }),
    parseHTML: () => [{ tag: "span[data-field]" }],
    renderHTML: ({ node, HTMLAttributes }) => {
      const ok = isAvailable(node.attrs.name);
      return [
        "span",
        mergeAttributes(HTMLAttributes, {
          class: ok ? "email-chip" : "email-chip email-chip-missing",
          ...(ok ? {} : { title: "This email doesn't receive this field" }),
        }),
        labelFor(node.attrs.name),
      ];
    },
    renderText: ({ node }) => labelFor(node.attrs.name),
    addKeyboardShortcuts() {
      return {
        // Chrome ignores Home when the cursor sits right after a chip that ends the line.
        Home: () => {
          const { $from, empty } = this.editor.state.selection;
          const endsLine = !$from.nodeAfter || $from.nodeAfter.type.name === "hardBreak";
          if (!empty || !endsLine || $from.nodeBefore?.type.name !== this.name) return false;
          let start = $from.start();
          $from.parent.forEach((child, offset) => {
            const end = $from.start() + offset + child.nodeSize;
            if (child.type.name === "hardBreak" && end <= $from.pos) start = end;
          });
          return this.editor.commands.setTextSelection(start);
        },
      };
    },
  });
}

/** The "@" menu. Rendering is handled by the React side. */
export type FieldSuggestion = Pick<SuggestionOptions<EmailField, EmailField>, "items" | "render">;

function createAtMenu(suggestion: FieldSuggestion) {
  return Extension.create({
    name: "atMenu",
    addProseMirrorPlugins() {
      return [
        Suggestion<EmailField, EmailField>({
          editor: this.editor,
          pluginKey: new PluginKey("fieldAtMenu"),
          char: "@",
          allowSpaces: true,
          command: ({ editor, range, props }) => {
            editor.chain().focus().insertContentAt(range, { type: "field", attrs: { name: props.key } }).run();
          },
          ...suggestion,
        }),
      ];
    },
  });
}

interface Options {
  labelFor: (key: string) => string;
  isAvailable: (key: string) => boolean;
  suggestion?: FieldSuggestion;
}

export function bodyExtensions({ labelFor, isAvailable, suggestion }: Options): Extensions {
  return [
    StarterKit.configure({
      paragraph: false, heading: false, link: false, blockquote: false, code: false, codeBlock: false,
      strike: false, underline: false, orderedList: false, horizontalRule: false, trailingNode: false,
      bulletList: false, listItem: false,
    }),
    Paragraph,
    Heading,
    Divider,
    DetailsCard,
    EmailButton,
    EmailLink,
    BulletList,
    ListItem,
    createField(labelFor, isAvailable),
    ...(suggestion ? [createAtMenu(suggestion)] : []),
  ];
}

const BulletList = Node.create({
  name: "bulletList",
  group: "block",
  content: "listItem+",
  addAttributes: () => ({ style: styleAttribute(LIST_STYLE), hideWhen: hideWhenAttribute }),
  parseHTML: () => [{ tag: "ul" }, { tag: "ol" }],
  renderHTML: ({ HTMLAttributes }) => ["ul", HTMLAttributes, 0],
});

const ListItem = Node.create({
  name: "listItem",
  // One line per bullet, so the stored HTML stays simple.
  content: "paragraph",
  defining: true,
  addAttributes: () => ({ style: styleAttribute(LIST_ITEM_STYLE) }),
  parseHTML: () => [{ tag: "li" }],
  renderHTML: ({ HTMLAttributes }) => ["li", HTMLAttributes, 0],
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.splitListItem(this.name),
      "Shift-Tab": () => this.editor.commands.liftListItem(this.name),
    };
  },
});

export function subjectExtensions({ labelFor, isAvailable, suggestion }: Options): Extensions {
  return [
    StarterKit.configure({
      document: false, paragraph: false, heading: false, link: false, blockquote: false, code: false,
      codeBlock: false, strike: false, underline: false, orderedList: false, horizontalRule: false,
      trailingNode: false, bulletList: false, listItem: false, listKeymap: false, bold: false, italic: false,
      hardBreak: false,
    }),
    Node.create({ name: "doc", topNode: true, content: "paragraph" }),
    Node.create({
      name: "paragraph",
      content: "(text | field)*",
      parseHTML: () => [{ tag: "p" }],
      renderHTML: () => ["p", 0],
      addKeyboardShortcuts: () => ({ Enter: () => true, "Shift-Enter": () => true }),
    }),
    createField(labelFor, isAvailable),
    ...(suggestion ? [createAtMenu(suggestion)] : []),
  ];
}
