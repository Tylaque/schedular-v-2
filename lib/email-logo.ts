import { randomUUID } from "node:crypto";
import { fitLogo } from "@/lib/logo";
import { escapeHtml, renderTemplate } from "@/lib/template-utils";

export type EmailLogo = { url: string; width: number; height: number; company: string };
type Email = { subject: string; bodyHtml: string };

/**
 * Outlook ignores sizes in the style, so they are also given as attributes. The
 * text style is for the company name, which shows when pictures are blocked.
 */
export function logoImage(logo: EmailLogo): string {
  const { width, height } = fitLogo(logo, 180, 48);
  return `<img src="${escapeHtml(logo.url)}" alt="${escapeHtml(logo.company)}" width="${width}" height="${height}" style="display:block;border:0;width:${width}px;height:${height}px;font-size:14px;line-height:1.2;font-weight:700;color:#374151;" />`;
}

/** Puts the logo at the top, inside the email's own outer box if it has one. */
export function addLogo(bodyHtml: string, logo: EmailLogo | null): string {
  if (!logo) return bodyHtml;
  const at = bodyHtml.match(/^\s*<div\b[^>]*>/)?.[0].length ?? 0;
  // A <div>, because the notes we add look for the email's paragraphs.
  return `${bodyHtml.slice(0, at)}<div style="margin:0 0 20px;">${logoImage(logo)}</div>${bodyHtml.slice(at)}`;
}

/**
 * Fills in a template and adds the project's logo: where the template has its
 * company logo field, or else at the top. Without a logo it changes nothing.
 */
export function renderWithLogo(
  template: Email, context: Record<string, string>, logo: EmailLogo | null, render: (t: Email, c: Record<string, string>) => Email = renderTemplate,
): Email {
  if (!logo) return render(template, context);
  const mark = `LOGO${randomUUID().replace(/-/g, "")}`;
  const bodyHtml = template.bodyHtml
    .replace(/<img\b[^>]*\{\{company_logo\}\}[^>]*>/gi, "{{company_logo}}")
    .split("{{company_logo}}").join(mark);
  // A space counts as "has a logo" for parts hidden when there is one.
  const email = render({ subject: template.subject, bodyHtml }, { ...context, company_logo: " " });
  // Inside a link's address or a style it can only be left out.
  const [before, ...rest] = email.bodyHtml.replace(/<[^>]*>/g, (tag) => tag.split(mark).join("")).split(mark);
  return {
    subject: email.subject,
    bodyHtml: rest.length ? before + logoImage(logo) + rest.join("") : addLogo(before, logo),
  };
}
