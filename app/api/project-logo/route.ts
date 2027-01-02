import { NextResponse } from "next/server";
import { requireActiveSession } from "@/lib/authz";
import { LOGO_MAX_BYTES, LOGO_TOO_BIG, LOGO_WRONG_TYPE } from "@/lib/logo";
import { LogoError, processLogo } from "@/lib/logo-image";
import { checkRateLimit } from "@/lib/rate-limit";

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Checks and resizes a chosen logo, and sends it back to preview. Nothing is saved here. */
export async function POST(req: Request) {
  const actor = await requireActiveSession(() => null);
  if (!actor || !("id" in actor)) return refuse("Please sign in again.", 401);
  if (actor.role !== "org_owner" && actor.role !== "super_admin") return refuse("You don't have permission to do this.", 403);
  if (!checkRateLimit(`logo:${actor.id}`, 40, 15 * 60 * 1000)) return refuse("That's a lot of pictures. Please try again in 15 minutes.", 429);

  // Refused before reading, so a huge file never reaches memory.
  const length = Number(req.headers.get("content-length"));
  if (!(length > 0) || length > LOGO_MAX_BYTES + 10_000) return refuse(LOGO_TOO_BIG, 413);
  const file = await req.formData().then((form) => form.get("file")).catch(() => null);
  if (!(file instanceof Blob)) return refuse(LOGO_WRONG_TYPE, 400);
  try {
    const logo = await processLogo(Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ src: `data:${logo.contentType};base64,${logo.image.toString("base64")}`, width: logo.width, height: logo.height });
  } catch (err) {
    if (err instanceof LogoError) return refuse(err.message, 400);
    throw err;
  }
}
