import type { ProjectStatus } from "@prisma/client";
import type { ProjectWithAdmins } from "@/lib/data/projects";

export const NOT_TAKING_BOOKINGS = "This project isn't taking bookings";

/**
 * Only active projects take new bookings: draft, paused, closed and archived
 * ones do not. Bookings already made can still be viewed and cancelled.
 */
export function isTakingBookings(project: { status: ProjectStatus }): boolean {
  return project.status === "active";
}

/**
 * What the public booking page is given. Everything passed to it can be read in
 * the page's source, so the team's names and the owner are left out.
 */
export function bookingPageProject(project: ProjectWithAdmins) {
  return {
    id: project.id,
    name: project.name,
    company: project.company,
    logo: project.logo,
    description: project.description,
    durationMinutes: project.durationMinutes,
    timezone: project.timezone,
    meetingPlatformPreference: project.meetingPlatformPreference,
    maxBookingsPerParticipant: project.maxBookingsPerParticipant,
    /** Someone who mustn't know who the interviewer is can't choose them. */
    choosesInterviewer: project.assignmentMode === "PARTICIPANT_CHOICE" && !project.hidesInterviewer,
  };
}

export const ARCHIVED_RESCHEDULE =
  "This project has been archived, so you can't change the time yourself. Please contact the person who arranged your session.";

/** On an archived project only admins can move bookings. */
export function canParticipantReschedule(project: { status: ProjectStatus }): boolean {
  return project.status !== "archived";
}
