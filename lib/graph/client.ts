import { db } from "@/lib/db";
import { getValidGraphAccessToken } from "@/lib/graph/tokens";
import { zonedTimeToInstant } from "@/lib/timezone";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

export function buildAdminConsentUrl(): string {
  const params = new URLSearchParams({
    client_id: process.env.AZURE_AD_CLIENT_ID!,
    redirect_uri: `${process.env.AUTH_URL ?? process.env.NEXTAUTH_URL!}/api/auth/callback/azure-ad`,
    response_type: "code",
    scope: "openid profile email offline_access User.Read Calendars.ReadWrite OnlineMeetings.ReadWrite",
  });
  return `https://login.microsoftonline.com/common/adminconsent?${params}`;
}

export interface BookingMeetingInfo {
  participantName: string;
  participantEmail: string;
  adminId: string;
  dateKey: string;
  time: string;
  /** The project's IANA timezone; dateKey and time are local to it. */
  timezone: string;
  durationMinutes: number;
  /** Keeps the guest list private, so the participant can't see the interviewer in it. */
  hideInterviewer: boolean;
}

export type GraphFailure = {
  error: "personal" | "insufficient_permissions" | "not_found" | "unknown";
  detail?: string;
};

/** One Microsoft call as this person. Never throws. */
async function graph(ownerId: string, method: string, path: string, body?: unknown): Promise<{ data: any } | GraphFailure> {
  const owner = await db.admin.findUnique({ where: { id: ownerId }, select: { accountType: true } });
  if (owner?.accountType === "personal") {
    return { error: "personal", detail: "Personal Microsoft accounts cannot host Teams meetings" };
  }
  try {
    const accessToken = await getValidGraphAccessToken(ownerId);
    if (!accessToken) return { error: "insufficient_permissions", detail: "No valid Microsoft Graph token available" };
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({})); // removing something returns no body
    if (res.ok) return { data };
    const detail = data?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 404 || res.status === 410) return { error: "not_found", detail };
    if (res.status === 403) return { error: "insufficient_permissions", detail };
    if (res.status === 400 && data?.error?.code === "AuthenticationError") return { error: "personal", detail };
    return { error: "unknown", detail };
  } catch (err: any) {
    return { error: "unknown", detail: err?.message ?? String(err) };
  }
}

/** Start and end in UTC for Microsoft, or null if the timezone or time is invalid. */
function meetingTimes(booking: BookingMeetingInfo): { start: string; end: string } | null {
  const start = zonedTimeToInstant(booking.dateKey, booking.time, booking.timezone);
  if (!start) return null;
  const end = new Date(start.getTime() + booking.durationMinutes * 60000);
  return { start: start.toISOString(), end: end.toISOString() };
}

function invalidTime(booking: BookingMeetingInfo): GraphFailure {
  return {
    error: "unknown",
    detail: `Could not work out the session time: check the project's timezone ("${booking.timezone}")`,
  };
}

/** The parts of the invite that can change: when it is, and who is invited. */
async function inviteDetails(booking: BookingMeetingInfo, times: { start: string; end: string }) {
  const interviewer = await db.admin.findUnique({ where: { id: booking.adminId }, select: { email: true, name: true } });
  return {
    start: { dateTime: times.start, timeZone: "UTC" },
    end: { dateTime: times.end, timeZone: "UTC" },
    attendees: [
      { emailAddress: { address: booking.participantEmail, name: booking.participantName }, type: "required" },
      ...(interviewer?.email
        ? [{ emailAddress: { address: interviewer.email, name: interviewer.name }, type: "required" }]
        : []),
    ],
    hideAttendees: booking.hideInterviewer,
  };
}

/** The Teams link inside the invite, asking again if the first reply left it out. */
async function inviteLink(ownerId: string, eventId: string, event: any): Promise<string | undefined> {
  if (event?.onlineMeeting?.joinUrl) return event.onlineMeeting.joinUrl;
  const again = await graph(ownerId, "GET", `/me/events/${encodeURIComponent(eventId)}?$select=onlineMeeting`);
  return "data" in again ? again.data?.onlineMeeting?.joinUrl : undefined;
}

/** Sends a calendar invite with its own Teams meeting. */
export async function createInvite(
  ownerId: string,
  booking: BookingMeetingInfo,
): Promise<{ calendarEventId: string; joinUrl?: string } | GraphFailure> {
  const times = meetingTimes(booking);
  if (!times) return invalidTime(booking);
  const result = await graph(ownerId, "POST", "/me/events", {
    subject: `Booking: ${booking.participantName}`,
    ...(await inviteDetails(booking, times)),
    isOnlineMeeting: true,
    onlineMeetingProvider: "teamsForBusiness",
  });
  if ("error" in result) return result;
  if (!result.data.id) return { error: "unknown", detail: "Microsoft did not return a calendar invite" };
  return { calendarEventId: result.data.id, joinUrl: await inviteLink(ownerId, result.data.id, result.data) };
}

/** Changes the same invite to the booking's current time and people. Its Teams link stays the same. */
export async function updateInvite(
  ownerId: string,
  eventId: string,
  booking: BookingMeetingInfo,
): Promise<{ joinUrl?: string } | GraphFailure> {
  const times = meetingTimes(booking);
  if (!times) return invalidTime(booking);
  const result = await graph(ownerId, "PATCH", `/me/events/${encodeURIComponent(eventId)}`, await inviteDetails(booking, times));
  if ("error" in result) return result;
  return { joinUrl: await inviteLink(ownerId, eventId, result.data) };
}

/** Removes the invite. Microsoft tells everyone invited that it is cancelled. */
export async function deleteInvite(ownerId: string, eventId: string): Promise<{ data: unknown } | GraphFailure> {
  return graph(ownerId, "DELETE", `/me/events/${encodeURIComponent(eventId)}`);
}

/** A Teams meeting with no calendar invite. Only used when an invite can't be made. */
export async function createSeparateMeeting(
  ownerId: string,
  booking: BookingMeetingInfo,
): Promise<{ teamsMeetingId: string; joinUrl?: string } | GraphFailure> {
  const times = meetingTimes(booking);
  if (!times) return invalidTime(booking);
  const result = await graph(ownerId, "POST", "/me/onlineMeetings", {
    startDateTime: times.start,
    endDateTime: times.end,
    subject: `Booking: ${booking.participantName}`,
  });
  if ("error" in result) return result;
  if (!result.data.id) return { error: "unknown", detail: "Microsoft did not return a Teams meeting" };
  return { teamsMeetingId: result.data.id, joinUrl: result.data.joinWebUrl ?? result.data.joinUrl };
}

export async function deleteSeparateMeeting(ownerId: string, teamsMeetingId: string): Promise<{ data: unknown } | GraphFailure> {
  return graph(ownerId, "DELETE", `/me/onlineMeetings/${encodeURIComponent(teamsMeetingId)}`);
}
