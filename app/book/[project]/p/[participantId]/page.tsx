import { notFound, redirect } from "next/navigation";
import { getProjectBySlug } from "@/lib/data/projects";
import { getConsolidatedAvailability } from "@/lib/data/availability";
import { getSlotAdminMap } from "@/lib/data/bookings";
import { getParticipantById } from "@/lib/data/participants";
import { resolveBookingLink } from "@/lib/data/project-deletion";
import { bookingPageProject, isTakingBookings } from "@/lib/project-booking";
import ProjectUnavailable from "@/components/ProjectUnavailable";
import BookingFlow from "@/components/BookingFlow";

export const dynamic = "force-dynamic";

export default async function PersonalizedBookPage({
  params,
}: {
  params: Promise<{ project: string; participantId: string }>;
}) {
  const { project: slug, participantId } = await params;
  const project = await getProjectBySlug(slug);
  if (!project) {
    const link = await resolveBookingLink(slug);
    if (link === "deleted") return <ProjectUnavailable />;
    if (!link || link.slug === slug) return notFound();
    redirect(`/book/${link.slug}/p/${participantId}`);
  }
  if (!isTakingBookings(project)) return <ProjectUnavailable notTakingBookings />;

  const participant = await getParticipantById(participantId);
  if (!participant) return notFound();

  if (participant.projectId !== project.id) return notFound();

  const availability = await getConsolidatedAvailability(project.id, { participantEmail: participant.email });

  const pageProject = bookingPageProject(project);
  const slotAdminMap = pageProject.choosesInterviewer ? await getSlotAdminMap(project.id, availability) : undefined;

  return (
    <BookingFlow
      project={pageProject}
      availability={availability}
      slotAdminMap={slotAdminMap}
      prefillName={participant.name}
      prefillEmail={participant.email}
      participantId={participant.id}
    />
  );
}
