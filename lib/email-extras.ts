import { escapeHtml, renderTemplate } from "@/lib/template-utils";

/** Adds a paragraph to a finished email: at the very end, or just above the sign-off. */
export function addParagraph(bodyHtml: string, paragraph: string, where: "end" | "above sign-off"): string {
  const signOff = bodyHtml.lastIndexOf("<p");
  // With only one paragraph there's no sign-off, and going above it would come before the message.
  const at = where === "end" || signOff === bodyHtml.indexOf("<p") ? bodyHtml.trimEnd().match(/(<\/div>)?$/)!.index! : signOff;
  return bodyHtml.slice(0, at) + paragraph + bodyHtml.slice(at);
}

/** The join link as a paragraph, for emails whose template doesn't show it. */
export function joinParagraph(joinUrl: string, platform: string): string {
  return `<p style="margin:16px 0;"><a href="${escapeHtml(joinUrl)}" style="color:#4338CA;font-weight:600;">Join ${escapeHtml(platform)} meeting</a></p>`;
}

const DEMO_NOTE =
  "This was a demo booking, so there is no real meeting or calendar invite. Didn't book this? You can ignore this email.";

/**
 * An email to someone who tried the public demo. Anyone can type anyone's
 * address there, so nothing typed in the name box is ever repeated.
 */
export function renderDemoVisitorEmail(
  template: { subject: string; bodyHtml: string },
  context: Record<string, string>,
): { subject: string; bodyHtml: string } {
  const greet = (text: string) => text.replace(/\b(Hi|Hello|Dear)\s+\{\{participant_name\}\}/g, "$1 there");
  const { subject, bodyHtml } = renderTemplate(
    { subject: greet(template.subject), bodyHtml: greet(template.bodyHtml) },
    { ...context, participant_name: "you" },
  );
  // The standard confirmation promises an invite, which the note would contradict.
  const honest = bodyHtml.replace(/<p[^>]*>[^<]*\bcalendar invit[^<]*<\/p>\s*/gi, "");
  return { subject, bodyHtml: addParagraph(honest, `<p style="font-size:13px;color:#6b7280;">${DEMO_NOTE}</p>`, "end") };
}
