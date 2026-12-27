/** Tidies HTML copied from Word and Google Docs before the editor reads it. */
export function cleanPastedHtml(html: string): string {
  // Content copied inside the editor already follows the rules.
  if (html.includes("data-pm-slice")) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("style, script, meta, link, title, xml, img").forEach((el) => el.remove());

  // Google Docs wraps everything in a "not bold" <b>.
  doc.querySelectorAll<HTMLElement>("b, strong").forEach((el) => {
    if (/^(normal|400)$/.test(el.style.fontWeight)) el.replaceWith(...Array.from(el.childNodes));
  });

  // Word writes bullets as paragraphs with a typed bullet character in front.
  let list: HTMLUListElement | null = null;
  doc.querySelectorAll<HTMLElement>("p").forEach((p) => {
    const isBullet = /mso-list:(?!\s*none)/i.test(p.getAttribute("style") ?? "") || /MsoListParagraph/i.test(p.className);
    if (!isBullet) return;
    p.querySelectorAll<HTMLElement>("span").forEach((span) => {
      if (/mso-list:\s*ignore/i.test(span.getAttribute("style") ?? "")) span.remove();
    });
    const item = doc.createElement("li");
    item.append(...Array.from(p.childNodes));
    if (!list || p.previousElementSibling !== list) {
      list = doc.createElement("ul");
      p.before(list);
    }
    list.append(item);
    p.remove();
  });
  return doc.body.innerHTML;
}
