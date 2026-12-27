import { db } from "@/lib/db";
import { bookingDateWindow, countRangeSlots } from "@/lib/data/availability";
import { DEMO_SLUG, DEMO_STAFF_IDS } from "@/lib/demo";
import { projectLabel } from "@/lib/data/project-deletion";
import type { Prisma } from "@prisma/client";

export type ReportRow = Record<string, string | number | boolean | null>;

export type ReportDefinition = {
  slug: string;
  label: string;
  description: string;
  columns: { key: string; label: string }[];
};

export const REPORT_DEFINITIONS: ReportDefinition[] = [
  {
    slug: "bookings-summary",
    label: "Bookings Summary",
    description: "Confirmed bookings aggregated by project, admin, date range.",
    columns: [
      { key: "projectName", label: "Project" },
      { key: "adminName", label: "Admin" },
      { key: "dateKey", label: "Date" },
      { key: "time", label: "Time" },
      { key: "participantName", label: "Participant" },
      { key: "participantEmail", label: "Email" },
      { key: "status", label: "Status" },
      { key: "createdAt", label: "Created" },
    ],
  },
  {
    slug: "admin-utilization",
    label: "Admin Utilization",
    description: "Per-admin booking counts and slot fill rates per project.",
    columns: [
      { key: "projectName", label: "Project" },
      { key: "adminName", label: "Admin" },
      { key: "totalSlots", label: "Total Slots" },
      { key: "bookedSlots", label: "Booked" },
      { key: "utilization", label: "Utilization" },
    ],
  },
  {
    slug: "participant-activity",
    label: "Participant Activity",
    description: "All participants, their booking counts and status across projects.",
    columns: [
      { key: "projectName", label: "Project" },
      { key: "name", label: "Name" },
      { key: "email", label: "Email" },
      { key: "status", label: "Status" },
      { key: "bookingCount", label: "Bookings" },
    ],
  },
  {
    slug: "project-progress",
    label: "Project Progress",
    description: "Project-level view of slots vs bookings over time.",
    columns: [
      { key: "projectName", label: "Project" },
      { key: "status", label: "Status" },
      { key: "totalSlots", label: "Total Slots" },
      { key: "bookedSlots", label: "Booked" },
      { key: "durationDays", label: "Availability Period (Days)" },
    ],
  },
  {
    slug: "template-usage",
    label: "Template Versions",
    description: "Email template version history and override scopes.",
    columns: [
      { key: "category", label: "Category" },
      { key: "audience", label: "Audience" },
      { key: "projectName", label: "Scope" },
      { key: "version", label: "Version" },
      { key: "subject", label: "Subject" },
      { key: "isActive", label: "Active" },
      { key: "updatedAt", label: "Last Updated" },
    ],
  },
  {
    slug: "notification-log",
    label: "Notification Log",
    description: "All sent (test) notification records.",
    columns: [
      { key: "category", label: "Category" },
      { key: "recipientEmail", label: "Recipient" },
      { key: "recipientRole", label: "Role" },
      { key: "subject", label: "Subject" },
      { key: "status", label: "Status" },
      { key: "createdAt", label: "Sent At" },
    ],
  },
];

export async function generateReport(slug: string, ownerId?: string): Promise<ReportRow[]> {
  switch (slug) {
    case "bookings-summary":
      return generateBookingsSummary(ownerId);
    case "admin-utilization":
      return generateAdminUtilization(ownerId);
    case "participant-activity":
      return generateParticipantActivity(ownerId);
    case "project-progress":
      return generateProjectProgress(ownerId);
    case "template-usage":
      return generateTemplateUsage(ownerId);
    case "notification-log":
      return generateNotificationLog(ownerId);
    default:
      throw new Error(`Unknown report slug: ${slug}`);
  }
}

async function generateBookingsSummary(ownerId?: string): Promise<ReportRow[]> {
  const where: Prisma.BookingWhereInput = { status: "confirmed" };
  if (ownerId) {
    where.project = { ownerId };
  } else {
    where.project = { slug: { not: DEMO_SLUG } };
  }
  const rows = await db.booking.findMany({
    where,
    include: { project: { select: { name: true, deletedAt: true } }, admin: { select: { name: true } } },
    orderBy: [{ dateKey: "asc" }, { time: "asc" }],
  });
  return rows.map((r) => ({
    projectName: projectLabel(r.project),
    adminName: r.admin.name,
    dateKey: r.dateKey,
    time: r.time,
    participantName: r.participantName,
    participantEmail: r.participantEmail,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  }));
}

async function generateAdminUtilization(ownerId?: string): Promise<ReportRow[]> {
  const projectFilter = ownerId ? { ownerId } : { slug: { not: DEMO_SLUG } };
  const projects = await db.project.findMany({
    where: projectFilter,
    select: { id: true, name: true, deletedAt: true, availabilityPeriodDays: true },
  });
  const rows: ReportRow[] = [];
  for (const project of projects) {
    const window = bookingDateWindow(project.availabilityPeriodDays);
    const slotCounts = await countRangeSlots({ projectId: project.id, ...window });
    const adminFilter = ownerId
      ? { projectAssignments: { some: { project: { ownerId } } } }
      : { id: { notIn: DEMO_STAFF_IDS } };
    const admins = await db.admin.findMany({
      where: adminFilter,
      select: { id: true, name: true },
    });
    for (const admin of admins) {
      const bookingCount = await db.booking.count({
        where: { projectId: project.id, adminId: admin.id, status: "confirmed" },
      });
      const totalSlotsPerAdmin = slotCounts.byAdmin[admin.id] ?? 0;
      rows.push({
        projectName: projectLabel(project),
        adminName: admin.name,
        totalSlots: totalSlotsPerAdmin,
        bookedSlots: bookingCount,
        utilization: totalSlotsPerAdmin > 0 ? `${(Math.min(1, bookingCount / totalSlotsPerAdmin) * 100).toFixed(1)}%` : "0%",
      });
    }
  }
  return rows;
}

async function generateParticipantActivity(ownerId?: string): Promise<ReportRow[]> {
  const where = ownerId ? { project: { ownerId } } : { project: { slug: { not: DEMO_SLUG } } };
  const participants = await db.participant.findMany({
    where,
    include: { project: { select: { name: true, deletedAt: true } } },
    orderBy: [{ projectId: "asc" }, { email: "asc" }],
  });
  const rows: ReportRow[] = [];
  for (const p of participants) {
    const count = await db.booking.count({
      where: { projectId: p.projectId, participantEmail: p.email, status: "confirmed" },
    });
    rows.push({
      projectName: projectLabel(p.project),
      name: p.name,
      email: p.email,
      status: p.status,
      bookingCount: count,
    });
  }
  return rows;
}

async function generateProjectProgress(ownerId?: string): Promise<ReportRow[]> {
  const projectFilter = ownerId ? { ownerId } : { slug: { not: DEMO_SLUG } };
  const projects = await db.project.findMany({
    where: projectFilter,
    select: { id: true, name: true, deletedAt: true, status: true, availabilityPeriodDays: true },
  });
  const rows: ReportRow[] = [];
  for (const project of projects) {
    const window = bookingDateWindow(project.availabilityPeriodDays);
    const [availableSlots, bookedSlots] = await Promise.all([
      countRangeSlots({ projectId: project.id, ...window }).then((c) => c.total),
      db.booking.count({
        where: { projectId: project.id, status: "confirmed" },
      }),
    ]);
    rows.push({
      projectName: projectLabel(project),
      status: project.status,
      totalSlots: availableSlots,
      bookedSlots: bookedSlots,
      durationDays: project.availabilityPeriodDays,
    });
  }
  return rows;
}

async function generateTemplateUsage(ownerId?: string): Promise<ReportRow[]> {
  const projectFilter = ownerId ? { ownerId } : { slug: { not: DEMO_SLUG } };
  const projects = await db.project.findMany({
    where: projectFilter,
    select: { id: true, name: true, deletedAt: true },
  });
  const projectMap = new Map(projects.map((p) => [p.id, projectLabel(p)]));
  const templates = await db.emailTemplate.findMany({
    where: ownerId
      ? { OR: [{ projectId: null }, { project: { ownerId } }] }
      : {},
    orderBy: [{ category: "asc" }, { version: "asc" }],
  });
  return templates.map((t) => ({
    category: t.category,
    audience: t.audience,
    projectName: t.projectId ? projectMap.get(t.projectId) ?? t.projectId : "(Global)",
    version: t.version,
    subject: t.subject,
    isActive: t.isActive ? "Yes" : "No",
    updatedAt: t.updatedAt.toISOString(),
  }));
}

async function generateNotificationLog(ownerId?: string): Promise<ReportRow[]> {
  const where = ownerId
    ? { project: { ownerId } }
    : { NOT: { project: { is: { slug: DEMO_SLUG } } } };
  const logs = await db.notificationLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  return logs.map((l) => ({
    category: l.category,
    recipientEmail: l.recipientEmail,
    recipientRole: l.recipientRole,
    subject: l.subject,
    status: l.status,
    createdAt: l.createdAt.toISOString(),
  }));
}
