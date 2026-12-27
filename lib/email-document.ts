// Converts between a stored bodyHtml and the document the writing box edits
// (ProseMirror JSON). Stored templates keep their exact inline styles and
// {{#unless flag}} conditions: anything this file cannot represent is refused by
// openTemplate, and the template stays in Advanced mode untouched.
import { sanitizeTemplateHtml } from "@/lib/template-utils";

export interface DocNode {
  type: string;
  attrs?: Record<string, any>;
  content?: DocNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, any> }[];
}
type DocMark = NonNullable<DocNode["marks"]>[number];

/** Style of the outer <div>, or null for older templates that have none. */
export type Wrapper = string | null;

// Written exactly as the save clean-up leaves them (no trailing semicolon).
export const WRAPPER_STYLE = "font-family:sans-serif;max-width:600px;margin:0 auto";
export const HEADING_STYLE = "margin:0;font-size:20px;font-weight:700;color:#111827";
export const LINK_STYLE = "color:#4338CA";
export const BUTTON_ROW_STYLE = "margin:24px 0";
export const BUTTON_STYLE =
  "background:#4338CA;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600";
export const CARD_STYLE = "border:2px dashed #DCE1FB;border-radius:12px;padding:20px;margin:20px 0;background:#EEF1FD";
export const CARD_TITLE_STYLE = "margin:0 0 8px";
export const CARD_LINE_STYLE = "margin:0 0 4px";
export const CARD_PENDING_STYLE = "margin:12px 0 0;color:#6b7280";
export const CARD_JOIN_STYLE = "margin:12px 0 0";
export const CARD_JOIN_LINK_STYLE = "color:#4338CA;font-weight:600";
export const LIST_STYLE = "margin:0 0 16px;padding:0 0 0 24px";
export const LIST_ITEM_STYLE = "margin:0 0 4px";

class Unsupported extends Error {}

// ---------------------------------------------------------------------------
// bodyHtml -> document
// ---------------------------------------------------------------------------

const TOKENS =
  /\{\{#unless\s+(\w+)\}\}|\{\{\/unless\s+(\w+)\}\}|\{\{(\w+)\}\}|<(\/?)([a-z0-9]+)((?:\s+[a-z]+="[^"]*")*)\s*\/?>|[^<{]+|[<{]/g;

function decode(s: string): string {
  return s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

function readAttrs(raw: string, allowed: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, name, value] of raw.matchAll(/([a-z]+)="([^"]*)"/g)) {
    if (!allowed.includes(name)) throw new Unsupported(`attribute ${name}`);
    out[name] = decode(value);
  }
  return out;
}

function trimEdges(nodes: DocNode[]): DocNode[] {
  const out = nodes.map((n) => ({ ...n }));
  if (out[0]?.type === "text") out[0].text = out[0].text!.replace(/^[ \n]+/, "");
  const last = out[out.length - 1];
  if (last?.type === "text") last.text = last.text!.replace(/[ \n]+$/, "");
  return out.filter((n) => n.type !== "text" || n.text);
}

function parse(html: string): { wrapper: Wrapper; doc: DocNode } {
  const tokens = [...html.trim().matchAll(TOKENS)];
  let i = 0;
  const isBlank = (m: RegExpMatchArray) => !m[1] && !m[2] && !m[3] && !m[5] && !m[0].trim();

  function inline(end: string): DocNode[] {
    const out: DocNode[] = [];
    const open: { tag: string; mark: DocMark }[] = [];
    for (; i < tokens.length; i++) {
      const m = tokens[i];
      const marks = open.map((o) => o.mark);
      const withMarks = marks.length ? { marks } : {};
      const tag = m[5];
      if (m[1] || m[2]) throw new Unsupported("condition inside a line");
      if (m[3]) {
        out.push({ type: "field", attrs: { name: m[3] }, ...withMarks });
      } else if (tag && m[4]) {
        if (!open.length && tag === end) {
          i++;
          return trimEdges(out);
        }
        if (open.pop()?.tag !== tag) throw new Unsupported(`nesting of ${tag}`);
      } else if (tag === "br") {
        out.push({ type: "hardBreak", ...withMarks });
      } else if (tag === "strong" || tag === "em") {
        readAttrs(m[6], []);
        open.push({ tag, mark: { type: tag === "strong" ? "bold" : "italic" } });
      } else if (tag === "a") {
        const a = readAttrs(m[6], ["href", "style"]);
        open.push({ tag, mark: { type: "link", attrs: { href: a.href ?? "", style: a.style ?? null } } });
      } else if (tag) {
        throw new Unsupported(`tag ${tag}`);
      } else {
        const text = decode(m[0]).replace(/[ \t\r\n]+/g, " ");
        const last = out[out.length - 1];
        if (last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(marks)) last.text += text;
        else out.push({ type: "text", text, ...withMarks });
      }
    }
    throw new Unsupported(`unclosed ${end}`);
  }

  function paragraph(style: string | null, hideWhen: string | null, content: DocNode[]): DocNode {
    if (!content.length && style?.includes("border-top")) return { type: "divider", attrs: { style, hideWhen } };
    const only = content.length === 1 ? content[0] : null;
    const link = only?.type === "text" && only.marks?.length === 1 && only.marks[0].type === "link" ? only.marks[0] : null;
    if (link && /background:/.test(link.attrs!.style ?? "")) {
      return { type: "emailButton", attrs: { style, hideWhen, linkStyle: link.attrs!.style, href: link.attrs!.href, label: only!.text } };
    }
    if (only?.type === "hardBreak" && !only.marks) return { type: "paragraph", attrs: { style, hideWhen, collapsed: false } };
    return content.length
      ? { type: "paragraph", attrs: { style, hideWhen, collapsed: false }, content }
      : { type: "paragraph", attrs: { style, hideWhen, collapsed: true } };
  }

  function list(style: string | null, hideWhen: string | null): DocNode {
    const items: DocNode[] = [];
    for (; i < tokens.length; ) {
      const m = tokens[i++];
      if (isBlank(m)) continue;
      if (m[5] === "ul" && m[4]) {
        if (!items.length) throw new Unsupported("empty list");
        return { type: "bulletList", attrs: { style, hideWhen }, content: items };
      }
      if (m[5] !== "li" || m[4]) throw new Unsupported("content between list items");
      const itemStyle = readAttrs(m[6], ["style"]).style ?? null;
      const content = inline("li");
      items.push({
        type: "listItem", attrs: { style: itemStyle },
        content: [{ type: "paragraph", ...(content.length ? { content } : {}) }],
      });
    }
    throw new Unsupported("unclosed list");
  }

  function blocks(end: string | null, inCard: boolean): DocNode[] {
    const out: DocNode[] = [];
    let hideWhen: string | null = null;
    let inside = 0;
    while (i < tokens.length) {
      const m = tokens[i++];
      if (isBlank(m)) continue;
      if (m[1]) {
        if (hideWhen) throw new Unsupported("nested condition");
        hideWhen = m[1];
        inside = 0;
        continue;
      }
      if (m[2]) {
        if (hideWhen !== m[2] || inside !== 1) throw new Unsupported("condition around several lines");
        hideWhen = null;
        continue;
      }
      const tag = m[5];
      if (tag && m[4] && tag === end) {
        if (hideWhen) throw new Unsupported("unclosed condition");
        return out;
      }
      if (!tag || m[4]) throw new Unsupported("text outside a paragraph");
      const style = readAttrs(m[6], ["style"]).style ?? null;
      inside++;
      if (tag === "p") {
        out.push(paragraph(style, hideWhen, inline("p")));
      } else if (tag === "h1") {
        const content = inline("h1");
        out.push({ type: "heading", attrs: { style, hideWhen }, ...(content.length ? { content } : {}) });
      } else if (tag === "ul" && !inCard) {
        out.push(list(style, hideWhen));
      } else if (tag === "div" && !inCard) {
        const content = blocks("div", true);
        if (!content.length) throw new Unsupported("empty box");
        out.push({ type: "detailsCard", attrs: { style, hideWhen }, content });
      } else {
        throw new Unsupported(`tag ${tag}`);
      }
    }
    if (end) throw new Unsupported(`unclosed ${end}`);
    return out;
  }

  const first = tokens[0];
  let wrapper: Wrapper = null;
  let content: DocNode[];
  if (first?.[5] === "div" && first[6].includes("max-width")) {
    i = 1;
    wrapper = readAttrs(first[6], ["style"]).style ?? null;
    content = blocks("div", false);
    if (tokens.slice(i).some((m) => !isBlank(m))) throw new Unsupported("content after the email");
  } else {
    content = blocks(null, false);
  }
  return { wrapper, doc: { type: "doc", content: content.length ? content : [{ type: "paragraph" }] } };
}

// ---------------------------------------------------------------------------
// document -> bodyHtml
// ---------------------------------------------------------------------------

const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const encodeAttr = (s: string) => encode(s).replace(/"/g, "&quot;");
const styleAttr = (style?: string | null) => (style == null ? "" : ` style="${encodeAttr(style)}"`);

const MARK_ORDER = ["link", "bold", "italic"];
const CLOSE: Record<string, string> = { link: "</a>", bold: "</strong>", italic: "</em>" };

function openMark(m: DocMark): string {
  if (m.type === "link") return `<a href="${encodeAttr(m.attrs?.href ?? "")}"${styleAttr(m.attrs?.style)}>`;
  return m.type === "bold" ? "<strong>" : "<em>";
}

function writeInline(nodes: DocNode[] = []): string {
  let out = "";
  const open: DocMark[] = [];
  const same = (a: DocMark, b: DocMark) =>
    a.type === b.type && a.attrs?.href === b.attrs?.href && a.attrs?.style === b.attrs?.style;
  const closeTo = (n: number) => {
    while (open.length > n) out += CLOSE[open.pop()!.type];
  };
  for (const node of nodes) {
    const marks = [...(node.marks ?? [])].sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
    let keep = 0;
    while (keep < open.length && marks.some((m) => same(m, open[keep]))) keep++;
    closeTo(keep);
    for (const mark of marks) {
      if (open.some((o) => same(o, mark))) continue;
      out += openMark(mark);
      open.push(mark);
    }
    if (node.type === "text") out += encode(node.text ?? "");
    else if (node.type === "field") out += `{{${node.attrs!.name}}}`;
    else if (node.type === "hardBreak") out += "<br />";
  }
  closeTo(0);
  return out;
}

function writeBlock(node: DocNode): string {
  const a = node.attrs ?? {};
  let html: string;
  switch (node.type) {
    case "heading":
      html = `<h1${styleAttr(a.style)}>${writeInline(node.content)}</h1>`;
      break;
    case "divider":
      html = `<p${styleAttr(a.style)}></p>`;
      break;
    case "emailButton":
      html = `<p${styleAttr(a.style)}><a href="${encodeAttr(a.href ?? "")}"${styleAttr(a.linkStyle)}>${encode(a.label ?? "")}</a></p>`;
      break;
    case "detailsCard":
      html = `<div${styleAttr(a.style)}>\n${(node.content ?? []).map(writeBlock).join("")}</div>`;
      break;
    case "bulletList":
      // One item per line, so the plain-text copy of the email keeps them apart.
      html = `<ul${styleAttr(a.style)}>\n${(node.content ?? [])
        .map((li) => `<li${styleAttr(li.attrs?.style)}>${writeInline(li.content?.[0]?.content)}</li>\n`)
        .join("")}</ul>`;
      break;
    default:
      // A blank line needs a <br /> to keep its height in email.
      html = `<p${styleAttr(a.style)}>${node.content?.length ? writeInline(node.content) : a.collapsed ? "" : "<br />"}</p>`;
  }
  return a.hideWhen ? `{{#unless ${a.hideWhen}}}${html}\n{{/unless ${a.hideWhen}}}` : `${html}\n`;
}

export function writeTemplate(doc: DocNode, wrapper: Wrapper = WRAPPER_STYLE): string {
  const inner = (doc.content ?? []).map(writeBlock).join("");
  return wrapper === null ? inner.trim() : `<div${styleAttr(wrapper)}>\n${inner}</div>`;
}

// ---------------------------------------------------------------------------
// Opening stored templates
// ---------------------------------------------------------------------------

/** Ignores only line breaks and spacing that email apps ignore too. */
function normalise(html: string): string {
  return html
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/ ?(<\/?(?:div|p|h1|ul|li)\b[^>]*>|\{\{[#/]unless \w+\}\}) ?/g, "$1")
    .trim();
}

export function sameTemplate(a: string, b: string): boolean {
  return a === b || normalise(sanitizeTemplateHtml(a)) === normalise(sanitizeTemplateHtml(b));
}

export type OpenResult = { ok: true; wrapper: Wrapper; doc: DocNode } | { ok: false; reason: string };

/** Opens a template for visual editing only if writing it back loses nothing. */
export function openTemplate(bodyHtml: string): OpenResult {
  if (!bodyHtml.trim()) return { ok: true, wrapper: WRAPPER_STYLE, doc: { type: "doc", content: [{ type: "paragraph" }] } };
  try {
    const clean = sanitizeTemplateHtml(bodyHtml);
    const { wrapper, doc } = parse(clean);
    if (!sameTemplate(writeTemplate(doc, wrapper), clean)) return { ok: false, reason: "would change on save" };
    return { ok: true, wrapper, doc };
  } catch (err) {
    if (err instanceof Unsupported) return { ok: false, reason: err.message };
    throw err;
  }
}

/** Subject lines are plain text with fields. */
export function openSubject(subject: string): DocNode {
  const content = subject
    .split(/(\{\{\w+\}\})/)
    .filter(Boolean)
    .map((part): DocNode => {
      const name = /^\{\{(\w+)\}\}$/.exec(part)?.[1];
      return name ? { type: "field", attrs: { name } } : { type: "text", text: part };
    });
  return { type: "doc", content: [{ type: "paragraph", ...(content.length ? { content } : {}) }] };
}

export function writeSubject(doc: DocNode): string {
  return (doc.content?.[0]?.content ?? [])
    .map((n) => (n.type === "field" ? `{{${n.attrs!.name}}}` : n.text ?? ""))
    .join("");
}
