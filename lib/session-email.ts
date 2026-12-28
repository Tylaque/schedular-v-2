import { formatClock, formatDay, sessionIn } from "@/lib/timezone";

type When = { dateKey: string; time: string };

/** A session's date and time fields, as the person receiving the email should read them. */
export function sessionFields(session: When, projectZone: string, viewerZone: string, previous?: When): Record<string, string> {
  const now = sessionIn(session.dateKey, session.time, projectZone, viewerZone);
  const old = previous && sessionIn(previous.dateKey, previous.time, projectZone, viewerZone);
  return {
    session_date: formatDay(now.dateKey),
    session_time: formatClock(now.time),
    time_zone: now.zone,
    ...(old ? { old_session_date: formatDay(old.dateKey), old_session_time: formatClock(old.time) } : {}),
  };
}

/** Used instead of the interviewer's name where a participant must not see it. */
export const HIDDEN_INTERVIEWER = "your interviewer";
