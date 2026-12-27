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
  id: string;
  projectId: string;
  participantName: string;
  participantEmail: string;
  adminId: string;
  dateKey: string;
  time: string;
  /** The project's IANA timezone; dateKey and time are local to it. */
  timezone: string;
  durationMinutes: number;
  calendarEventId?: string;
}

/** Start and end in UTC for Microsoft, or null if the timezone or time is invalid. */
function meetingTimes(booking: BookingMeetingInfo): { start: string; end: string } | null {
  const start = zonedTimeToInstant(booking.dateKey, booking.time, booking.timezone);
  if (!start) return null;
  const end = new Date(start.getTime() + booking.durationMinutes * 60000);
  return { start: start.toISOString(), end: end.toISOString() };
}

function invalidTimeDetail(booking: BookingMeetingInfo): string {
  return `Could not work out the session time: check the project's timezone ("${booking.timezone}")`;
}

export async function createMeetingEvent(
  ownerId: string,
  booking: BookingMeetingInfo,
): Promise<{
  teamsMeetingId: string;
  calendarEventId?: string;
  joinUrl?: string;
} | { error: "personal" | "insufficient_permissions" | "unknown"; detail?: string }> {
  const ownerAdmin = await db.admin.findUnique({ where: { id: ownerId }, select: { accountType: true } });
  if (ownerAdmin?.accountType === "personal") {
    return { error: "personal", detail: "Personal Microsoft accounts cannot host Teams meetings" };
  }

  const assignedAdmin = await db.admin.findUnique({ where: { id: booking.adminId }, select: { email: true, name: true } });

  const accessToken = await getValidGraphAccessToken(ownerId);
  if (!accessToken) {
    return { error: "insufficient_permissions", detail: "No valid Microsoft Graph token available" };
  }

  const times = meetingTimes(booking);
  if (!times) return { error: "unknown", detail: invalidTimeDetail(booking) };
  const { start, end } = times;

  try {
    const meetingRes = await fetch(`${GRAPH_BASE}/me/onlineMeetings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        startDateTime: start,
        endDateTime: end,
        subject: `Booking: ${booking.participantName}`,
      }),
    });

    if (!meetingRes.ok) {
      const errBody = await meetingRes.json().catch(() => ({}));
      const code = errBody?.error?.code ?? "";
      const message = errBody?.error?.message ?? `HTTP ${meetingRes.status}`;

      if (meetingRes.status === 403) {
        return { error: "insufficient_permissions", detail: message };
      }

      if (meetingRes.status === 400 && code === "AuthenticationError") {
        return { error: "personal", detail: message };
      }

      return { error: "unknown", detail: message };
    }

    const meeting = await meetingRes.json();

    const eventRes = await fetch(`${GRAPH_BASE}/me/events`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        subject: `Booking: ${booking.participantName}`,
        start: { dateTime: start, timeZone: "UTC" },
        end: { dateTime: end, timeZone: "UTC" },
        isOnlineMeeting: true,
        onlineMeetingProvider: "teamsForBusiness",
        attendees: [
          {
            emailAddress: { address: booking.participantEmail, name: booking.participantName },
            type: "required",
          },
          ...(assignedAdmin?.email
            ? [{
                emailAddress: { address: assignedAdmin.email, name: assignedAdmin.name },
                type: "required",
              }]
            : []),
        ],
      }),
    });

    let calendarEventId: string | undefined;
    // The calendar invite has its own Teams meeting. Save that link, so the
    // booking page and emails lead to the same meeting as the invite.
    let joinUrl: string | undefined = meeting.joinWebUrl ?? meeting.joinUrl;
    if (eventRes.ok) {
      const event = await eventRes.json();
      calendarEventId = event.id;
      joinUrl = event.onlineMeeting?.joinUrl ?? joinUrl;
    }

    return {
      teamsMeetingId: meeting.id,
      calendarEventId,
      joinUrl,
    };
  } catch (err: any) {
    return { error: "unknown", detail: err?.message ?? String(err) };
  }
}

export async function deleteMeetingEvent(
  ownerId: string,
  teamsMeetingId: string,
): Promise<{ success: true } | { error: string }> {
  const accessToken = await getValidGraphAccessToken(ownerId);
  if (!accessToken) return { error: "No valid token" };

  try {
    const res = await fetch(`${GRAPH_BASE}/me/onlineMeetings/${teamsMeetingId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok && res.status !== 404) {
      return { error: `HTTP ${res.status}` };
    }

    return { success: true };
  } catch (err: any) {
    return { error: err?.message ?? String(err) };
  }
}

export async function updateMeetingEventTime(
  ownerId: string,
  booking: BookingMeetingInfo,
): Promise<{ success: true } | { error: "personal" | "insufficient_permissions" | "unknown"; detail?: string }> {
  const admin = await db.admin.findUnique({ where: { id: ownerId }, select: { accountType: true } });
  if (admin?.accountType === "personal") {
    return { error: "personal" };
  }

  const accessToken = await getValidGraphAccessToken(ownerId);
  if (!accessToken) return { error: "insufficient_permissions" };

  const times = meetingTimes(booking);
  if (!times) return { error: "unknown", detail: invalidTimeDetail(booking) };
  const { start, end } = times;

  try {
    const eventId = booking.calendarEventId;
    if (!eventId) {
      return { error: "unknown", detail: "No calendarEventId — cannot update event" };
    }

    const res = await fetch(`${GRAPH_BASE}/me/events/${eventId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        start: { dateTime: start, timeZone: "UTC" },
        end: { dateTime: end, timeZone: "UTC" },
      }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      return { error: "unknown", detail: errBody?.error?.message ?? `HTTP ${res.status}` };
    }

    return { success: true };
  } catch (err: any) {
    return { error: "unknown", detail: err?.message ?? String(err) };
  }
}
