import { headers } from "next/headers";
import { db } from "@/lib/db";
import { sameEmail } from "@/lib/consent";
import { requireActiveSession } from "@/lib/authz";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/**
 * Someone from the team, signed in with an account that is still active.
 * Only the session counts: an admin link from an email isn't proof of who is using it.
 */
export async function isTeamMember(): Promise<boolean> {
  return (await requireActiveSession(() => null)) !== null;
}

/** The signed-in team member's email address, or null for everyone else. */
export async function teamEmail(): Promise<string | null> {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return null;
  return (await db.admin.findUnique({ where: { id: actor.id }, select: { email: true } }))?.email ?? null;
}

/** Who is answering: a team member can only answer for themselves, never for someone else. */
export async function answeringFor(email: string): Promise<"participant" | "team"> {
  const own = await teamEmail();
  return own !== null && !sameEmail(own, email) ? "team" : "participant";
}

/**
 * Whether this network has used up its attempts. High enough for a whole office
 * or classroom, which share one address. Doesn't apply to the team.
 */
export async function networkLimitReached(
  action: "booking" | "waitlist" | "manage-cancel" | "manage-reschedule"
): Promise<boolean> {
  if (await isTeamMember()) return false;
  return !checkRateLimit(`${action}:${getClientIp(await headers())}`, 50, 15 * 60 * 1000);
}
