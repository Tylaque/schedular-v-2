import { NextResponse } from "next/server";
import { sendReminders } from "@/lib/data/reminders";
import { sendTermsReminders } from "@/lib/data/consent-emails";
import { syncAllRecording } from "@/lib/data/recording";
import { isValidCronAuthorization } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isValidCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  console.log("[cron:reminders] START");
  const results = await sendReminders();
  // Neither may stop the session reminders above from counting as done.
  try {
    results.terms = await sendTermsReminders();
    await syncAllRecording();
  } catch (err) {
    console.error("[cron:reminders] consent follow-up failed:", err);
    results.errors++;
  }
  console.log("[cron:reminders] DONE", results);

  return NextResponse.json(results);
}
