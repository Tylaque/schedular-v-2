import type { ProjectStatus } from "@prisma/client";

export const NOT_TAKING_BOOKINGS = "This project isn't taking bookings";

/**
 * Only active projects take new bookings: draft, paused, closed and archived
 * ones do not. Bookings already made can still be viewed, moved and cancelled.
 */
export function isTakingBookings(project: { status: ProjectStatus }): boolean {
  return project.status === "active";
}
