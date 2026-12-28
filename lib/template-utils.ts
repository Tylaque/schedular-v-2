import type { Prisma } from "@prisma/client";
import sanitizeHtml from "sanitize-html";
import { unlinkedName } from "@/lib/participant-name";

const TEMPLATE_ALLOWED_TAGS = ["div", "h1", "p", "strong", "a", "br", "img", "em", "ul", "li"];
const SAFE_CSS_VALUE = /^(?!.*(?:url\s*\(|expression|javascript|@import|\\|[<>])).{1,120}$/i;
const TEMPLATE_ALLOWED_STYLES: Record<string, Record<string, RegExp[]>> = {
  "*": Object.fromEntries([
    "font-family", "max-width", "margin", "font-size", "font-weight", "color",
    "background", "background-color", "border", "border-top", "border-radius",
    "padding", "text-align", "text-decoration", "letter-spacing", "line-height",
    "overflow", "display",
  ].map((property) => [property, [SAFE_CSS_VALUE]])),
};

/** Sanitize template markup while preserving placeholders in text and URL attributes. */
export function sanitizeTemplateHtml(input: string): string {
  const tokens: string[] = [];
  const protectedInput = input.replace(/\{\{[\w#/$\s]+\}\}/g, (token) => {
    const marker = `TEMPLATEPLACEHOLDER${tokens.length}END`;
    tokens.push(token);
    return marker;
  });
  const clean = sanitizeHtml(protectedInput, {
    allowedTags: TEMPLATE_ALLOWED_TAGS,
    allowedAttributes: { "*": ["style"], a: ["href", "style"], img: ["src", "alt", "width", "height"] },
    allowedStyles: TEMPLATE_ALLOWED_STYLES,
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["https"] },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      img: (_tagName, attribs) => {
        const safeAttributes = { ...attribs };
        if (!/^https:\/\//i.test(safeAttributes.src ?? "")) delete safeAttributes.src;
        return { tagName: "img", attribs: safeAttributes };
      },
    },
  });
  return clean.replace(/TEMPLATEPLACEHOLDER(\d+)END/g, (_match, index: string) => tokens[Number(index)] ?? "");
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export type EmailTemplateWithDefault = Prisma.EmailTemplateGetPayload<{}> & {
  isGlobalDefault: boolean;
};

export type EmailCategoryTuple = {
  value: string;
  label: string;
  defaultAudience: string;
};

export const ALL_CATEGORIES: EmailCategoryTuple[] = [
  { value: "admin_invitation", label: "Admin Invitation", defaultAudience: "admin" },
  { value: "availability_request", label: "Availability Request", defaultAudience: "admin" },
  { value: "participant_invitation", label: "Participant Invitation", defaultAudience: "participant" },
  { value: "booking_confirmation", label: "Booking Confirmation", defaultAudience: "participant" },
  { value: "reminder_24h", label: "24h Reminder", defaultAudience: "participant" },
  { value: "reminder_1h", label: "1h Reminder", defaultAudience: "participant" },
  { value: "reminder", label: "Reminder", defaultAudience: "participant" },
  { value: "reschedule_notice", label: "Reschedule Notice", defaultAudience: "participant" },
  { value: "cancellation_notice", label: "Cancellation Notice", defaultAudience: "participant" },
  { value: "waitlist_offer", label: "Waitlist Offer", defaultAudience: "participant" },
  { value: "zoom_fallback_to_teams", label: "Zoom → Teams Fallback (Owner)", defaultAudience: "super_admin" },
  { value: "zoom_pool_full_no_fallback", label: "Zoom Unavailable, No Fallback (Owner)", defaultAudience: "super_admin" },
];

/**
 * Process {{#unless KEY}}...{{/unless KEY}} conditional blocks.
 * If context[KEY] is any truthy string, the block content is removed entirely.
 * If the key is absent or falsy, only the tags are removed — content is kept.
 * Blocks can be nested (innermost matched first via non-greedy regex + loop).
 */
function processUnlessBlocks(
  text: string,
  context: Record<string, string>
): string {
  const re = /\{\{#unless\s+(\w+)\}\}([\s\S]*?)\{\{\/unless\s+\1\}\}/g;
  let prev = "";
  while (prev !== text) {
    prev = text;
    text = text.replace(re, (_match, key: string, content: string) => {
      return context[key] ? "" : content;
    });
  }
  return text;
}

/** Adds the timezone after a session's time when the template doesn't show it anywhere. */
function labelTime(text: string, context: Record<string, string>): string {
  if (!context.time_zone || text.includes("{{time_zone}}")) return text;
  const time = text.includes("{{session_time}}") ? "{{session_time}}" : "{{old_session_time}}";
  return text.split(time).join(`${time} {{time_zone}}`);
}

export function renderTemplate(
  template: { subject: string; bodyHtml: string },
  values: Record<string, string>
): { subject: string; bodyHtml: string } {
  // Participants type their own name, and anyone can book.
  const context = values.participant_name
    ? { ...values, participant_name: unlinkedName(values.participant_name) }
    : values;
  let subject = template.subject;
  let bodyHtml = template.bodyHtml;

  subject = labelTime(processUnlessBlocks(subject, context), context);
  bodyHtml = labelTime(processUnlessBlocks(bodyHtml, context), context);

  for (const key of Object.keys(context)) {
    const re = new RegExp(`\\{\\{${key}\\}\\}`, "g");
    subject = subject.replace(re, () => context[key].replace(/[\r\n\u0000-\u001f\u007f]/g, ""));
    bodyHtml = bodyHtml.replace(re, () => escapeHtml(context[key]));
  }
  subject = subject.replace(/[\r\n\u0000-\u001f\u007f]/g, "");
  return { subject, bodyHtml: sanitizeTemplateHtml(bodyHtml) };
}
