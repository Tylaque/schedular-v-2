// Ready-to-edit starting points for new templates, and the one-click session
// details card. Built as editor documents so they always open in the writing box.
import {
  BUTTON_ROW_STYLE, BUTTON_STYLE, CARD_JOIN_LINK_STYLE, CARD_JOIN_STYLE, CARD_LINE_STYLE, CARD_PENDING_STYLE,
  CARD_STYLE, CARD_TITLE_STYLE, writeTemplate, type DocNode,
} from "@/lib/email-document";

type Part = string | DocNode;

const text = (value: string, ...marks: string[]): DocNode => ({
  type: "text", text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}),
});
const field = (name: string, ...marks: string[]): DocNode => ({
  type: "field", attrs: { name }, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}),
});
const br: DocNode = { type: "hardBreak" };

function line(parts: Part[], style: string | null = null, hideWhen: string | null = null): DocNode {
  return {
    type: "paragraph",
    attrs: { style, hideWhen, collapsed: false },
    content: parts.map((p) => (typeof p === "string" ? text(p) : p)),
  };
}
const p = (...parts: Part[]) => line(parts);

export function buttonNode(label: string, href: string): DocNode {
  return { type: "emailButton", attrs: { style: BUTTON_ROW_STYLE, hideWhen: null, linkStyle: BUTTON_STYLE, href, label } };
}

/** The details card for this email, or null when the email has no session. */
export function sessionCard(category: string, audience: string): DocNode | null {
  if (["participant_invitation", "admin_invitation", "verification_pin"].includes(category)) return null;
  const lines: DocNode[] = [
    line([field("project_name", "bold")], CARD_TITLE_STYLE),
    line([field("session_date"), " · ", field("session_time")], CARD_LINE_STYLE),
  ];
  if (category !== "waitlist_offer") lines.push(line([field("time_zone")], CARD_LINE_STYLE));

  const isZoomAlert = category.startsWith("zoom_");
  if (["booking_confirmation", "reminder", "reschedule_notice", "cancellation_notice"].includes(category)) {
    lines.push(line(["Interviewer: ", field("admin_name")], CARD_LINE_STYLE, "is_feedback"));
  }
  if (isZoomAlert) lines.push(line(["Participant: ", field("participant_name")], CARD_LINE_STYLE));
  if (category === "booking_confirmation") {
    if (audience !== "participant") {
      lines.push(line(["Participant: ", field("participant_name"), " (", field("participant_email"), ")"], CARD_LINE_STYLE));
    }
    lines.push(line(["The meeting link is on its way. We'll email it to you shortly."], CARD_PENDING_STYLE, "has_meeting_link"));
    const join = [{ type: "link", attrs: { href: "{{meeting_link}}", style: CARD_JOIN_LINK_STYLE } }];
    lines.push(line([
      { ...text("Join "), marks: join },
      { ...field("meeting_platform_label"), marks: join },
      { ...text(" meeting"), marks: join },
    ], CARD_JOIN_STYLE, "no_meeting_link"));
    if (audience === "super_admin") {
      lines.push(line(["Zoom account: ", field("zoom_account_label"), " (", field("zoom_account_email"), ")"], CARD_LINE_STYLE, "no_zoom_account"));
    }
  }
  return { type: "detailsCard", attrs: { style: CARD_STYLE, hideWhen: null }, content: lines };
}

const signOff = (words = "Best regards,") => p(words, br, field("company_name"));
const hi = (name: string) => p("Hi ", field(name), ",");

function starterParts(category: string, audience: string): { subject: string; content: DocNode[] } | null {
  const card = sessionCard(category, audience)!;
  const project = field("project_name", "bold");
  switch (category) {
    case "participant_invitation":
      return {
        subject: "You're invited to book a session — {{project_name}}",
        content: [
          hi("participant_name"),
          p("You're invited to schedule a ", project, " session with ", field("company_name"), "."),
          p("Please choose a time that works for you."),
          buttonNode("Book a time", "{{booking_link}}"),
          p("If none of the times suit you, you can join the waitlist from the same page."),
          signOff(),
        ],
      };
    case "booking_confirmation":
      return audience === "participant"
        ? {
            subject: "Confirmed: {{project_name}} on {{session_date}}",
            content: [
              hi("participant_name"),
              p("Your session is confirmed. Here are the details."),
              card,
              buttonNode("Manage my booking", "{{manage_booking_link}}"),
              p("Need a different time? Use the button above to reschedule or cancel."),
              signOff(),
            ],
          }
        : {
            subject: "New session booked: {{participant_name}} — {{project_name}}",
            content: [
              p("Hello,"),
              p("A new ", project, " session has been booked with ", field("admin_name"), "."),
              card,
              buttonNode("View this session", "{{manage_booking_link}}"),
              signOff(),
            ],
          };
    case "reschedule_notice":
      return {
        subject: "New time: {{project_name}} on {{session_date}}",
        content: [
          p("Hello,"),
          p("The ", project, " session for ", field("participant_name"), " has moved from ", field("old_session_date"),
            " at ", field("old_session_time"), " to the time below."),
          card,
          buttonNode("View this session", "{{manage_booking_link}}"),
          p("We're sorry for any inconvenience."),
          signOff(),
        ],
      };
    case "cancellation_notice":
      return {
        subject: "Cancelled: {{project_name}} on {{session_date}}",
        content: [
          p("Hello,"),
          p("The session below for ", field("participant_name"), " has been cancelled."),
          card,
          p("We're sorry for any inconvenience."),
          signOff(),
        ],
      };
    case "reminder":
      return {
        subject: "Reminder: {{project_name}} on {{session_date}} at {{session_time}}",
        content: [
          hi("participant_name"),
          p("This is a reminder that your session is coming up."),
          card,
          buttonNode("View my session", "{{manage_booking_link}}"),
          p("Please find a quiet space and check your camera and microphone."),
          signOff("See you there,"),
        ],
      };
    case "waitlist_offer":
      return {
        subject: "A time just opened up — {{project_name}}",
        content: [
          hi("participant_name"),
          p("A time has opened up and it's yours if you want it."),
          card,
          buttonNode("Claim this time", "{{booking_link}}"),
          p("This offer lasts 24 hours."),
          signOff(),
        ],
      };
    case "admin_invitation":
      return {
        subject: "You've been added to {{project_name}} at {{company_name}}",
        content: [
          hi("admin_name"),
          p("You've been added to ", project, " at ", field("company_name"), "."),
          p("Sign in with your usual email and password to get started."),
          buttonNode("Sign in", "{{booking_link}}"),
          signOff(),
        ],
      };
    case "zoom_fallback_to_teams":
      return {
        subject: "Zoom unavailable — {{project_name}} session moved to Teams",
        content: [
          hi("admin_name"),
          p("Zoom wasn't available for this session, so a ", text("Microsoft Teams", "bold"), " meeting was created instead."),
          card,
          p("You don't need to do anything unless you want to review your Zoom accounts."),
          buttonNode("View this session", "{{manage_booking_link}}"),
          signOff(),
        ],
      };
    case "zoom_pool_full_no_fallback":
      return {
        subject: "Action needed — no meeting link for {{project_name}} on {{session_date}}",
        content: [
          hi("admin_name"),
          p("This session was booked without a meeting link, because no Zoom meeting could be created."),
          card,
          p("Please send the participant a meeting link, then add a Zoom account or let this project use Teams."),
          buttonNode("View this session", "{{manage_booking_link}}"),
          signOff(),
        ],
      };
    default:
      return null;
  }
}

export function starterTemplate(category: string, audience: string): { subject: string; bodyHtml: string } {
  const parts = starterParts(category, audience);
  return parts
    ? { subject: parts.subject, bodyHtml: writeTemplate({ type: "doc", content: parts.content }) }
    : { subject: "", bodyHtml: "" };
}
