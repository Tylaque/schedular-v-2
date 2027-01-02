import sanitizeHtml from "sanitize-html";

/** Keeps only plain formatting: paragraphs, headings, lists, bold, italic and links. */
export function cleanConsentHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ["p", "h3", "strong", "em", "ul", "li", "a", "br"],
    allowedAttributes: { a: ["href", "target", "rel"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
    transformTags: {
      h1: () => ({ tagName: "h3", attribs: {} }),
      h2: () => ({ tagName: "h3", attribs: {} }),
      a: (_tag, { href }) => ({ tagName: "a", attribs: href ? { href, target: "_blank", rel: "noopener noreferrer" } : {} }),
    },
  })
    .replace(/>\s*\n\s*</g, "><")
    .replace(/\s*\n\s*/g, " ")
    .replace(/(<p>(<br \/>|\s|&nbsp;)*<\/p>)+$/, "")
    .trim();
}

export function consentPlainText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}
