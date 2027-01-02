import { notFound, redirect } from "next/navigation";
import { getProjectBySlug } from "@/lib/data/projects";
import { getConsolidatedAvailability } from "@/lib/data/availability";
import { getSlotAdminMap } from "@/lib/data/bookings";
import { isDemoProjectId } from "@/lib/demo";
import { resolveBookingLink } from "@/lib/data/project-deletion";
import { bookingPageProject, isTakingBookings } from "@/lib/project-booking";
import ProjectUnavailable from "@/components/ProjectUnavailable";
import BookingFlow from "@/components/BookingFlow";
import { getConsentForm } from "@/lib/data/consent";
import { teamEmail } from "@/lib/public-limit";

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

  const pageProject = bookingPageProject(project);
  const slotAdminMap = pageProject.choosesInterviewer ? await getSlotAdminMap(project.id, availability) : undefined;

  const consentForm = await getConsentForm(project.id, { teamEmail: await teamEmail() });

  return <BookingFlow consentForm={consentForm} project={pageProject} availability={availability} slotAdminMap={slotAdminMap} isDemo={isDemoProjectId(project.id)} />;
}
