import type { ProjectStatus } from "@prisma/client";

export const NOT_TAKING_BOOKINGS = "This project isn't taking bookings";

/**
 * Only active projects take new bookings: draft, paused, closed and archived
 * ones do not. Bookings already made can still be viewed and cancelled.
 */
export function isTakingBookings(project: { status: ProjectStatus }): boolean {
  return project.status === "active";
}

export const ARCHIVED_RESCHEDULE =
  "This project has been archived, so you can't change the time yourself. Please contact the person who arranged your session.";

/** On an archived project only admins can move bookings. */
export function canParticipantReschedule(project: { status: ProjectStatus }): boolean {
  return project.status !== "archived";
}
