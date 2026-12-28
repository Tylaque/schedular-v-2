import { notFound, redirect } from "next/navigation";
import { getProjectBySlug } from "@/lib/data/projects";
import { getConsolidatedAvailability } from "@/lib/data/availability";
import { getSlotAdminMap } from "@/lib/data/bookings";
import { resolveBookingLink } from "@/lib/data/project-deletion";
import { isTakingBookings } from "@/lib/project-booking";
import ProjectUnavailable from "@/components/ProjectUnavailable";
import BookingFlow from "@/components/BookingFlow";

export const dynamic = "force-dynamic";

export default async function BookPage({
  params,
}: {
  params: Promise<{ project: string }>;
}) {
  const { project: slug } = await params;
  const project = await getProjectBySlug(slug);
  if (!project) {
    const link = await resolveBookingLink(slug);
    if (link === "deleted") return <ProjectUnavailable />;
    if (!link || link.slug === slug) return notFound();
    redirect(`/book/${link.slug}`);
  }
  if (!isTakingBookings(project)) return <ProjectUnavailable notTakingBookings />;

  const availability = await getConsolidatedAvailability(project.id);

  const slotAdminMap =
    project.assignmentMode === "PARTICIPANT_CHOICE"
      ? await getSlotAdminMap(project.id, availability)
      : undefined;

  return <BookingFlow project={project} availability={availability} slotAdminMap={slotAdminMap} />;
}
