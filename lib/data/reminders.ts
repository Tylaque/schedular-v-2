import { db } from "@/lib/db";
import { getEmailLogo } from "@/lib/data/project-logo";
import { renderWithLogo } from "@/lib/email-logo";
import { DEMO_PROJECT_ID } from "@/lib/demo";
import { hidesInterviewer } from "@/lib/data/session-types";
import { getActiveTemplate, renderTemplate } from "@/lib/data/templates";
import { hoursUntilSession } from "@/lib/slotHelpers";
import { getReminderSchedules } from "@/lib/data/reminder-schedules";
import { Resend } from "resend";
import { stripHtml } from "@/lib/html-to-text";
import { HIDDEN_INTERVIEWER, sessionFields } from "@/lib/session-email";
import { ownZone } from "@/lib/timezone";
import { getEmailFrom, getEmailReplyTo } from "@/lib/email-config";

type ReminderResult = Record<string, number> & { checked: number; errors: number };

const DEFAULT_SCHEDULES = [
  { hoursBefore: 24, label: "24 Hour Reminder" },
  { hoursBefore: 1, label: "1 Hour Reminder" },
];

// How far from the exact moment a reminder may still go out, in hours. Anything
// older than this is never sent, so a job that starts late, or a change to the
// code, can't release a backlog of old reminders.
const EARLY = 0.25;
const LATE = 1;

// Reminders sent before each one was tied to its booking have no dedupKey.
// They were sent at most 1.75 hours before this code could consider the same
// reminder again, so looking this far back is always enough.
const OLD_STYLE_LOOKBACK_MS = 3 * 3600000;

function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Records a reminder before it is sent, unless it was already recorded. The
 * lock means two jobs running at the same moment can't both claim it. Returns
 * the log id, or null if this reminder was already handled.
 */
async function claimReminder(entry: {
  dedupKey: string;
  templateId: string | null;
  projectId: string;
  recipientEmail: string;
  subject: string;
  renderedBody: string;
  hoursBefore: number;
}): Promise<string | null> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${entry.dedupKey}))`;
    const already = await tx.notificationLog.findFirst({
      where: {
        OR: [
          { dedupKey: entry.dedupKey },
          {
            dedupKey: null,
            category: "reminder",
            projectId: entry.projectId,
            recipientEmail: entry.recipientEmail,
            hoursBefore: entry.hoursBefore,
            status: { not: "test" },
            createdAt: { gte: new Date(Date.now() - OLD_STYLE_LOOKBACK_MS) },
          },
        ],
      },
      select: { id: true },
    });
    if (already) return null;
    const row = await tx.notificationLog.create({
      // Counts as failed until the email service accepts it.
      data: { ...entry, category: "reminder", recipientRole: "participant", status: "failed" },
      select: { id: true },
    });
    return row.id;
  });
}

export async function sendReminders(): Promise<ReminderResult> {
  const results: ReminderResult = { checked: 0, errors: 0 };
  // Missing email settings stop the job here, before any reminder is recorded.
  const resend = new Resend(process.env.RESEND_API_KEY ?? "");
  const from = getEmailFrom();
  const replyTo = getEmailReplyTo();
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
  // Search wide enough for the longest reminder in any timezone. The exact time
  // of each session decides what is due.
  const longest = await db.reminderSchedule.aggregate({ where: { isActive: true }, _max: { hoursBefore: true } });
  const hoursAhead = Math.max(24, longest._max.hoursBefore ?? 0);
  const today = new Date().toISOString().slice(0, 10);
  const firstDate = addDays(today, -1);
  const lastDate = addDays(today, Math.ceil(hoursAhead / 24) + 2);

  const bookings = await db.booking.findMany({
    where: {
      status: "confirmed",
      // The demo's sessions never take place.
      projectId: { not: DEMO_PROJECT_ID },
      project: { deletedAt: null },
      dateKey: { gte: firstDate, lte: lastDate },
    },
    select: {
      id: true,
      projectId: true,
      adminId: true,
      participantName: true,
      participantEmail: true,
      participantTimezone: true,
      dateKey: true,
      time: true,
      project: {
        select: { slug: true, name: true, company: true, timezone: true },
      },
      admin: {
        select: { name: true },
      },
      meetingPlatform: true,
      teamsJoinUrl: true,
      zoomJoinUrl: true,
    },
  });

  results.checked = bookings.length;
  const scheduleCache = new Map<string, { hoursBefore: number; label: string }[]>();

  for (const booking of bookings) {
    const tz = booking.project.timezone || "Africa/Nairobi";
    const recipientEmail = booking.participantEmail;
    const hours = hoursUntilSession(booking.dateKey, booking.time, tz);

    if (!(hours > 0)) continue; // already started

    if (!scheduleCache.has(booking.projectId)) {
      const dbSchedules = await getReminderSchedules(booking.projectId);
      scheduleCache.set(
        booking.projectId,
        dbSchedules.length > 0
          ? dbSchedules.map((s) => ({ hoursBefore: s.hoursBefore, label: s.label }))
          : DEFAULT_SCHEDULES
      );
    }
    const schedules = scheduleCache.get(booking.projectId)!;

    for (const schedule of schedules) {
      if (hours < schedule.hoursBefore - LATE || hours > schedule.hoursBefore + EARLY) continue;

      const category = "reminder" as const;
      const dedupKey = `${category}_${schedule.hoursBefore}`;

      try {
        const template = await getActiveTemplate(category, booking.projectId);
        const hideInterviewer = await hidesInterviewer(booking.id);
        const joinUrl = booking.meetingPlatform === "zoom" ? booking.zoomJoinUrl : booking.teamsJoinUrl;
        const ctx = {
          participant_name: booking.participantName,
          project_name: booking.project.name ?? "",
          company_name: booking.project.company ?? "",
          // Only how the time reads. When a reminder is due never depends on this.
          ...sessionFields(booking, tz, ownZone(booking.participantTimezone, tz)),
          admin_name: hideInterviewer ? HIDDEN_INTERVIEWER : booking.admin.name ?? "",
          // Without a join link, the booking page says so and who to contact.
          meeting_link: joinUrl ?? `${baseUrl}/manage/${booking.id}`,
          booking_link: `${baseUrl}/book/${booking.project.slug}`,
          manage_booking_link: `${baseUrl}/manage/${booking.id}`,
          company_logo: "",
          reminder_label: schedule.label,
          is_feedback: hideInterviewer ? "true" : "",
        };
        const rendered = renderWithLogo(template, ctx, await getEmailLogo(booking.projectId));

        const logId = await claimReminder({
          dedupKey: `reminder:${booking.id}:${schedule.hoursBefore}`,
          templateId: template.id ?? null,
          projectId: booking.projectId,
          recipientEmail,
          subject: rendered.subject,
          renderedBody: rendered.bodyHtml,
          hoursBefore: schedule.hoursBefore,
        });
        if (!logId) continue;

        const sendResult = await resend.emails.send({
          from,
          replyTo,
          to: recipientEmail,
          subject: rendered.subject,
          html: rendered.bodyHtml,
          text: stripHtml(rendered.bodyHtml),
        });

        if (!sendResult.error && sendResult.data?.id) {
          await db.notificationLog.update({ where: { id: logId }, data: { status: "sent" } });
          results[dedupKey] = (results[dedupKey] || 0) + 1;
        } else {
          results.errors++;
        }
      } catch (err) {
        console.error(
          `[reminders] Failed to send ${dedupKey} for booking ${booking.id}:`,
          err
        );
        results.errors++;
      }
    }
  }

  return results;
}
