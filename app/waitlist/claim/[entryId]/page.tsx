import { notFound } from "next/navigation";
import { getWaitlistEntry } from "@/lib/data/waitlist";
import { isTakingBookings } from "@/lib/project-booking";
import ProjectUnavailable from "@/components/ProjectUnavailable";
import ClaimOffer from "./ClaimOffer";
import { getConsentForm } from "@/lib/data/consent";
import { logoInfo } from "@/lib/data/project-logo";
import { teamEmail } from "@/lib/public-limit";
import { verifyWaitlistClaimToken } from "@/lib/waitlist-claim-token";

export const dynamic = "force-dynamic";

export default async function ClaimPage({
  params,
  searchParams,
}: {
  params: Promise<{ entryId: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { entryId } = await params;
  const { token } = await searchParams;
  const verified = token ? verifyWaitlistClaimToken(token, entryId) : null;
  if (!verified) return notFound();
  const entry = await getWaitlistEntry(entryId);
  if (!entry) return notFound();
  if (entry.project.deletedAt) return <ProjectUnavailable />;
  if (!isTakingBookings(entry.project)) return <ProjectUnavailable notTakingBookings />;

  const consentForm = await getConsentForm(entry.projectId, { knownEmail: entry.email, teamEmail: await teamEmail() });
  return <ClaimOffer entry={entry} claimToken={token!} consentForm={consentForm} logo={logoInfo(entry.project.logo)} />;
}
