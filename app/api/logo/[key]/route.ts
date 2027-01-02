import { getPublicLogo } from "@/lib/data/project-logo";

export const dynamic = "force-dynamic";

/**
 * A project's logo, for booking pages and emails. Anyone can open it, so it says
 * nothing else: unknown, removed and deleted projects' logos all look the same.
 * Only the viewer's own browser may keep it, and not for long.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const logo = await getPublicLogo((await params).key);
  if (!logo) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(logo.image, {
    headers: {
      "Content-Type": logo.contentType,
      "Content-Length": String(logo.image.length),
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
