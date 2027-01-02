"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Clock, Check, CalendarDays, Loader2 } from "lucide-react";
import CompanyLogo from "@/components/CompanyLogo";
import type { LogoInfo } from "@/lib/logo";
import { claimWaitlistOfferAction } from "@/lib/actions";
import TimesShownIn from "@/components/TimesShownIn";
import { toSlot } from "@/lib/slots";
import { formatDay, ownZone } from "@/lib/timezone";
import { NOT_TAKING_BOOKINGS } from "@/lib/project-booking";
import { ConsentFields, PrivacyLine, useConsent } from "@/components/ConsentFields";
import type { ConsentForm } from "@/lib/consent";

export default function ClaimOffer({
  entry,
  claimToken,
  consentForm,
  logo,
}: {
  claimToken: string;
  consentForm: ConsentForm;
  logo: LogoInfo | null;
  entry: {
    id: string;
    name: string;
    email: string;
    dateKey: string | null;
    time: string | null;
    timezone: string | null;
    status: string;
    expiresAt: Date | null;
    project: { name: string; company: string; durationMinutes: number; timezone: string };
  };
}) {
  const [state, setState] = useState<"idle" | "claiming" | "claimed" | "expired" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const router = useRouter();
  const consent = useConsent(consentForm, entry.email);
  const [zone, setZone] = useState(ownZone(entry.timezone, entry.project.timezone));
  const slot = entry.dateKey && entry.time ? toSlot(entry.dateKey, entry.time, entry.project.timezone, zone) : null;

  const isExpired =
    entry.status !== "offered" ||
    (entry.expiresAt && new Date(entry.expiresAt) < new Date());

  if (isExpired && state === "idle") {
    return (
      <div className="min-h-screen w-full bg-gray-50 dark:bg-gray-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-8 text-center">
          <h3 className="text-lg font-bold text-gray-900 dark:text-gray-50 mb-2">Offer expired</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">This waitlist offer is no longer valid.</p>
        </div>
      </div>
    );
  }

  const handleClaim = async () => {
    if (consent.incomplete()) return;
    setState("claiming");
    const result = await claimWaitlistOfferAction(entry.id, claimToken, zone, consent.answers());
    if (result.ok) {
      setState("claimed");
    } else if (result.reason === "terms_required" || result.reason === "wording_changed") {
      setState("idle"); // the offer is still theirs
      consent.refuse(result.reason);
      router.refresh();
    } else {
      setState("expired");
      setErrorMsg(result.reason === "offer_expired" ? "This offer has expired." : result.reason === "project_unavailable" ? "This project is no longer available." : result.reason === "project_not_accepting" ? `${NOT_TAKING_BOOKINGS}.` : result.reason === "busy" ? "Lots of people are booking right now. Please try again in a moment." : "This slot was just taken.");
    }
  };

  if (state === "claimed") {
    return (
      <div className="min-h-screen w-full bg-gray-50 dark:bg-gray-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-8 text-center">
          <CompanyLogo logo={logo} company={entry.project.company} className="mx-auto mb-4" />
          <div className="w-14 h-14 rounded-full bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center mx-auto mb-4">
            <Check className="w-7 h-7 text-emerald-600 dark:text-emerald-300" />
          </div>
          <h3 className="text-xl font-bold text-gray-900 dark:text-gray-50 mb-1">You're booked!</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">Your slot has been confirmed. Check your email for details.</p>
        </div>
      </div>
    );
  }

  if (state === "expired") {
    return (
      <div className="min-h-screen w-full bg-gray-50 dark:bg-gray-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-8 text-center">
          <CompanyLogo logo={logo} company={entry.project.company} className="mx-auto mb-4" />
          <h3 className="text-lg font-bold text-gray-900 dark:text-gray-50 mb-2">Slot unavailable</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">{errorMsg}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-gray-50 dark:bg-gray-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-8">
        <div className="text-center mb-6">
          <CompanyLogo logo={logo} company={entry.project.company} className="mx-auto mb-4" />
          <div className="text-xs font-semibold tracking-wide text-brand-500 uppercase mb-1">{entry.project.company}</div>
          <h2 className="text-lg font-bold text-gray-900 dark:text-gray-50">{entry.project.name}</h2>
        </div>

        <div className="rounded-xl border-2 border-dashed border-brand-100 bg-brand-50/50 p-5 mb-6 dark:border-brand-700 dark:bg-brand-700/20">
          <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 mb-2">
            <CalendarDays className="w-4 h-4 text-gray-400 dark:text-gray-500" />
            {slot ? formatDay(slot.day) : "Date TBD"}
          </div>
          <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 mb-2">
            <Clock className="w-4 h-4 text-gray-400 dark:text-gray-500" />
            {slot?.label ?? "Time TBD"} · {entry.project.durationMinutes} min
          </div>
          <TimesShownIn zone={zone} at={slot ? new Date(slot.startMs) : undefined} onChange={setZone} />
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-3">
            Offer for <strong>{entry.name}</strong> ({entry.email})
          </p>
        </div>

        <div className="mb-4 flex flex-col gap-3 empty:hidden">
          <ConsentFields consent={consent} />
          <PrivacyLine notice={consentForm.privacy} />
        </div>
        <button
          onClick={handleClaim}
          disabled={state === "claiming"}
          className="w-full bg-brand-500 hover:bg-brand-600 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white text-sm font-semibold rounded-lg py-2.5 flex items-center justify-center gap-2"
        >
          {state === "claiming" ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> Claiming...</>
          ) : (
            "Claim this slot"
          )}
        </button>
      </div>
    </div>
  );
}
