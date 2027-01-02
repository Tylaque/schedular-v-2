"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Clock,
  Video,
  ArrowLeft,
  Check,
  Users,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  Loader2,
} from "lucide-react";
import { formatDay, zoneLabel } from "@/lib/timezone";
import { deviceTimezone } from "@/lib/timezone-options";
import { slotsByDay, type Slot } from "@/lib/slots";
import TimesShownIn from "@/components/TimesShownIn";
import { confirmBookingAction, joinWaitlistAction, getFilteredAvailabilityAction } from "@/lib/actions";
import { NAME_HAS_ADDRESS, nameHasAddress } from "@/lib/participant-name";
import CompanyLogo from "@/components/CompanyLogo";
import { NOT_TAKING_BOOKINGS, type bookingPageProject } from "@/lib/project-booking";
import { TimeSlotList } from "@/components/SlotPicker";
import { ConsentFields, PrivacyLine, useConsent } from "@/components/ConsentFields";
import type { ConsentForm, ConsentRefusal } from "@/lib/consent";

type Step = "calendar" | "admin" | "details" | "confirmed";
type BookingState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; reason: "slot_full" | "no_admin_available" | "rate_limited" | "too_short_notice" | "admin_not_eligible" | "max_bookings_reached" | "project_unavailable" | "project_not_accepting" | "demo_limit_reached" | "email_limit_reached" | "check_details" | "name_has_address" | "busy" };

const isConsentRefusal = (reason: string): reason is ConsentRefusal => reason === "terms_required" || reason === "wording_changed";

// Picking another time wouldn't help with these, so the form stays as it is.
const KEEPS_FORM: string[] = ["rate_limited", "demo_limit_reached", "email_limit_reached", "check_details", "name_has_address", "busy"];
// Another time might work, so people go back to the times with their details kept.
const PICK_ANOTHER: string[] = ["slot_full", "no_admin_available", "too_short_notice", "admin_not_eligible"];

const TIME_TAKEN = "Sorry, that time has just been taken. Please pick another. We've kept your name and email.";

function pad(n: number) {
  return n < 10 ? `0${n}` : `${n}`;
}
function dateKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DOW = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

export default function BookingFlow({
  project,
  availability,
  slotAdminMap,
  prefillName,
  prefillEmail,
  participantId,
  isDemo = false,
  consentForm,
}: {
  project: ReturnType<typeof bookingPageProject>;
  availability: Record<string, string[]>;
  slotAdminMap?: Record<string, Record<string, { id: string; name: string; initials: string }[]>>;
  prefillName?: string;
  prefillEmail?: string;
  participantId?: string;
  isDemo?: boolean;
  consentForm: ConsentForm;
}) {
  const router = useRouter();
  const today = useMemo(() => new Date(), []);
  const [monthCursor, setMonthCursor] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  // The participant's own timezone: this device's, unless they choose another.
  // Set after loading, so the server and browser never disagree.
  const [zone, setZone] = useState(project.timezone);
  // The chosen day as the participant sees it, which can differ from the project's.
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [step, setStep] = useState<Step>("calendar");
  const [name, setName] = useState(prefillName ?? "");
  const [email, setEmail] = useState(prefillEmail ?? "");
  const [bookingState, setBookingState] = useState<BookingState>({ status: "idle" });
  const [confirmedAdminName, setConfirmedAdminName] = useState<string | null>(null);
  const [confirmedMeetingPlatform, setConfirmedMeetingPlatform] = useState<string | null>(null);
  const [confirmedJoinUrl, setConfirmedJoinUrl] = useState<string | null>(null);
  const [calendarInviteSent, setCalendarInviteSent] = useState(false);
  const [wlName, setWlName] = useState("");
  const [wlEmail, setWlEmail] = useState("");
  const [wlSubmitted, setWlSubmitted] = useState(false);
  const [wlLoading, setWlLoading] = useState(false);
  const [selectedAdminId, setSelectedAdminId] = useState<string | null>(null);
  const [availabilityState, setAvailabilityState] = useState(availability);
  const [emailPromptDone, setEmailPromptDone] = useState(!!prefillEmail);
  const [emailPromptLoading, setEmailPromptLoading] = useState(false);
  const [emailPromptEmail, setEmailPromptEmail] = useState("");
  const [atLimit, setAtLimit] = useState(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const consent = useConsent(consentForm, email);
  const wlConsent = useConsent(consentForm, wlEmail);

  // router.refresh() brings the times that are free now.
  useEffect(() => setAvailabilityState(availability), [availability]);

  // The button they pressed is gone, so take them to the message.
  useEffect(() => {
    if (bookingState.status === "error" && PICK_ANOTHER.includes(bookingState.reason)) alertRef.current?.focus();
  }, [bookingState]);

  useEffect(() => {
    const device = deviceTimezone();
    if (device) setZone(device);
  }, []);

  const days = useMemo(() => slotsByDay(availabilityState, project.timezone, zone), [availabilityState, project.timezone, zone]);

  function changeZone(next: string) {
    const nextDays = slotsByDay(availabilityState, project.timezone, next);
    // Keep the same session selected; it may now fall on a different day.
    const same = selectedSlot && Object.values(nextDays).flat().find((s) => s.startMs === selectedSlot.startMs);
    setZone(next);
    setSelectedSlot(same || null);
    setSelectedDay(same ? same.day : selectedDay && nextDays[selectedDay] ? selectedDay : null);
    if (same) setMonthCursor(new Date(Number(same.day.slice(0, 4)), Number(same.day.slice(5, 7)) - 1, 1));
  }

  const daysInMonth = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 0).getDate();
  const firstDow = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1).getDay();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(monthCursor.getFullYear(), monthCursor.getMonth(), d));

  const selectedSlots = selectedDay ? days[selectedDay] ?? [] : [];
  // The offset on the chosen day, which can differ from today's.
  const shownAt = new Date(selectedSlot?.startMs ?? selectedSlots[0]?.startMs ?? today.getTime());
  const tz = zoneLabel(zone, shownAt);

  const handleConfirm = useCallback(async () => {
    if (!selectedSlot || !name || !email) return;
    if (nameHasAddress(name)) {
      setBookingState({ status: "error", reason: "name_has_address" });
      document.getElementById("booking-name")?.focus();
      return;
    }
    if (consent.incomplete()) return;
    setBookingState({ status: "loading" });
    const result = await confirmBookingAction({
      projectId: project.id,
      dateKey: selectedSlot.dateKey,
      time: selectedSlot.time,
      participantTimezone: zone,
      participantName: name,
      participantEmail: email,
      participantId,
      adminId: selectedAdminId ?? undefined,
      consent: consent.answers(),
    });
    if (result.ok) {
      setConfirmedAdminName(result.adminName);
      setConfirmedMeetingPlatform(result.meetingPlatform);
      setConfirmedJoinUrl(
        result.meetingPlatform === "zoom" ? result.zoomJoinUrl : result.teamsJoinUrl
      );
      setCalendarInviteSent(result.calendarInviteSent);
      setStep("confirmed");
      setBookingState({ status: "idle" });
    } else if (isConsentRefusal(result.reason)) {
      setBookingState({ status: "idle" });
      consent.refuse(result.reason);
      router.refresh(); // brings the wording that applies now
    } else {
      setBookingState({ status: "error", reason: result.reason });
      if (KEEPS_FORM.includes(result.reason)) return;
      if (PICK_ANOTHER.includes(result.reason)) {
        setStep("calendar");
        setSelectedSlot(null);
        setSelectedAdminId(null);
        // In case the day is now full and they'd like to join its waitlist.
        setWlName(name);
        setWlEmail(email);
        router.refresh();
        return;
      }
      setTimeout(() => {
        router.refresh();
        setStep("calendar");
        setSelectedDay(null);
        setSelectedSlot(null);
        setSelectedAdminId(null);
        setName("");
        setEmail("");
        consent.reset();
        setBookingState({ status: "idle" });
      }, 2500);
    }
  }, [selectedSlot, zone, name, email, project.id, router, participantId, selectedAdminId, consent]);

  // Only Teams bookings get a calendar invite, and a link may not exist yet.
  const onTheirWay = calendarInviteSent
    ? "A calendar invite and your Teams link are"
    : confirmedJoinUrl
      ? `Your confirmation and ${confirmedMeetingPlatform === "zoom" ? "Zoom" : "Teams"} link are`
      : "Your confirmation is";

  function resetAll() {
    setStep("calendar");
    setSelectedDay(null);
    setSelectedSlot(null);
    setName("");
    setEmail("");
    consent.reset();
    setSelectedAdminId(null);
    setConfirmedAdminName(null);
    setConfirmedMeetingPlatform(null);
    setConfirmedJoinUrl(null);
    setCalendarInviteSent(false);
    setBookingState({ status: "idle" });
  }

  const clearError = () => setBookingState((s) => (s.status === "error" ? { status: "idle" } : s));
  // Shown beside the name box instead of at the top.
  const nameError = bookingState.status === "error" && bookingState.reason === "name_has_address";

  const errorMessage =
    bookingState.status === "error"
      ? bookingState.reason === "slot_full"
        ? TIME_TAKEN
        : bookingState.reason === "rate_limited"
        ? "Lots of bookings are coming from your network. Please try again in 15 minutes."
        : bookingState.reason === "email_limit_reached"
        ? "You've reached today's booking limit. Please try again tomorrow."
        : bookingState.reason === "check_details"
        ? "Please check your name and email address, then try again."
        : bookingState.reason === "busy"
        ? "Lots of people are booking right now. Please try again in a moment."
        : bookingState.reason === "name_has_address"
        ? NAME_HAS_ADDRESS
        : bookingState.reason === "too_short_notice"
        ? "That slot is too close to book — please pick a time with more notice."
        : bookingState.reason === "admin_not_eligible"
        ? "That interviewer is no longer available for this slot — please choose another."
        : bookingState.reason === "max_bookings_reached"
        ? "You've reached the maximum number of bookings for this project."
        : bookingState.reason === "demo_limit_reached"
        ? "The demo has reached today's limit. Please try again tomorrow."
        : bookingState.reason === "project_unavailable"
        ? "This project is no longer available, so it can't be booked."
        : bookingState.reason === "project_not_accepting"
        ? `${NOT_TAKING_BOOKINGS}.`
        : TIME_TAKEN
      : null;

  return (
    <div className="min-h-screen w-full bg-gray-50 dark:bg-gray-950 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700">
        {errorMessage && !(nameError && step === "details") && (
          <div ref={alertRef} tabIndex={-1} role="alert" className="mx-6 mt-4 bg-red-50 dark:bg-red-900/40 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 rounded-lg p-3 text-sm">
            {errorMessage}
          </div>
        )}
        {step !== "confirmed" ? (
          <div className="grid grid-cols-1 md:grid-cols-[280px_1fr]">
            <div className="border-b md:border-b-0 md:border-r border-gray-200 dark:border-gray-700 p-6 flex flex-col gap-4">
              <CompanyLogo logo={project.logo} company={project.company} />
              <div className="text-xs font-semibold tracking-wide text-brand-500 uppercase">{project.company}</div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-gray-50 leading-snug">{project.name}</h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">{project.description}</p>
              <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                <Clock className="w-4 h-4 text-gray-400 dark:text-gray-500" />
                {project.durationMinutes} min
              </div>
              <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                <Video className="w-4 h-4 text-gray-400 dark:text-gray-500" />
                {project.meetingPlatformPreference === "zoom" ? "Zoom" : project.meetingPlatformPreference === "teams" ? "Microsoft Teams" : "Video call"}
              </div>
              <TimesShownIn zone={zone} at={shownAt} onChange={changeZone} />
            </div>

            <div className="p-6">
              {step === "calendar" && (
                <>
                {project.maxBookingsPerParticipant != null && !prefillEmail && !emailPromptDone && (
                  <div className="mb-4 p-4 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 rounded-lg">
                    <p className="text-sm text-blue-700 dark:text-blue-300 mb-2">
                      Enter your email to see available times. You can book up to {project.maxBookingsPerParticipant} session(s) per project.
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="email"
                        value={emailPromptEmail}
                        onChange={(e) => setEmailPromptEmail(e.target.value)}
                        placeholder="your@email.com"
                        className="flex-1 text-sm border border-blue-300 dark:border-blue-700 rounded-lg px-3 py-2 dark:bg-gray-800"
                        onKeyDown={async (e) => {
                          if (e.key === "Enter" && emailPromptEmail.trim()) {
                            setEmailPromptLoading(true);
                            const filtered = await getFilteredAvailabilityAction(project.id, emailPromptEmail.trim());
                            setAvailabilityState(filtered);
                            setEmail(emailPromptEmail.trim());
                            setEmailPromptDone(true);
                            setEmailPromptLoading(false);
                            if (Object.keys(filtered).length === 0) setAtLimit(true);
                          }
                        }}
                      />
                      <button
                        disabled={!emailPromptEmail.trim() || emailPromptLoading}
                        onClick={async () => {
                          setEmailPromptLoading(true);
                          const filtered = await getFilteredAvailabilityAction(project.id, emailPromptEmail.trim());
                          setAvailabilityState(filtered);
                          setEmail(emailPromptEmail.trim());
                          setEmailPromptDone(true);
                          setEmailPromptLoading(false);
                          if (Object.keys(filtered).length === 0) setAtLimit(true);
                        }}
                        className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white"
                      >
                        {emailPromptLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Show times"}
                      </button>
                    </div>
                  </div>
                )}
                {atLimit && emailPromptDone && (
                  <div className="mb-4 p-4 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg">
                    <p className="text-sm text-amber-700 dark:text-amber-300">
                      You've reached the maximum number of bookings ({project.maxBookingsPerParticipant}) for this project.
                    </p>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_200px] gap-6">
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <div className="font-semibold text-gray-900 dark:text-gray-50 flex items-center gap-2">
                        <CalendarDays className="w-4 h-4 text-brand-500" />
                        {MONTH_NAMES[monthCursor.getMonth()]} {monthCursor.getFullYear()}
                      </div>
                      <div className="flex gap-1">
                        <button
                          onClick={() => setMonthCursor(new Date(monthCursor.getFullYear(), monthCursor.getMonth() - 1, 1))}
                          className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 dark:text-gray-400"
                          aria-label="Previous month"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => setMonthCursor(new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1))}
                          className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 dark:text-gray-400"
                          aria-label="Next month"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-7 gap-1 text-center text-xs text-gray-400 dark:text-gray-500 mb-1">
                      {DOW.map((d) => <div key={d}>{d}</div>)}
                    </div>
                    <div className="grid grid-cols-7 gap-1">
                      {cells.map((d, i) => {
                        if (!d) return <div key={i} />;
                        const key = dateKey(d);
                        const disabled = !days[key];
                        const selected = key === selectedDay;
                        return (
                          <button
                            key={i}
                            disabled={disabled}
                            onClick={() => { setSelectedDay(key); setSelectedSlot(null); }}
                            className={
                              "aspect-square rounded-lg text-sm flex items-center justify-center transition-colors " +
                              (selected
                                ? "bg-brand-500 text-white font-semibold"
                                : disabled
                                ? "text-gray-300 dark:text-gray-400 cursor-not-allowed"
                                : "text-gray-700 dark:text-gray-200 hover:bg-brand-50 font-medium")
                            }
                          >
                            {d.getDate()}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="text-sm font-semibold text-gray-900 dark:text-gray-50 mb-3">
                      {selectedDay ? formatDay(selectedDay, "short") : "Pick a date"}
                    </div>
                    {!selectedDay && (
                      <p className="text-sm text-gray-400 dark:text-gray-500">Select a highlighted day to see open times.</p>
                    )}
                    {selectedDay && selectedSlots.length === 0 && (
                      <div>
                        {wlSubmitted ? (
                          <p className="text-sm text-green-600 dark:text-green-300 font-medium">You're on the waitlist! We'll email you if a slot opens up.</p>
                        ) : (
                          <div className="space-y-2">
                            <p className="text-sm text-gray-400 dark:text-gray-500">No open times this day. Join the waitlist:</p>
                            <input
                              value={wlName}
                              onChange={(e) => { setWlName(e.target.value); clearError(); }}
                              placeholder="Your name"
                              className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 dark:bg-gray-800"
                            />
                            <input
                              value={wlEmail}
                              onChange={(e) => { setWlEmail(e.target.value); clearError(); }}
                              placeholder="Your email"
                              className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 dark:bg-gray-800"
                            />
                            <ConsentFields consent={wlConsent} waitlist />
                            <PrivacyLine notice={consentForm.privacy} />
                            <button
                              disabled={!wlName || !wlEmail || wlLoading}
                              onClick={async () => {
                                if (wlConsent.incomplete()) return;
                                setWlLoading(true);
                                const joined = await joinWaitlistAction({ projectId: project.id, name: wlName, email: wlEmail, dateKey: selectedDay!, timezone: zone, consent: wlConsent.answers() });
                                setWlLoading(false);
                                if (joined.ok) setWlSubmitted(true);
                                else if (isConsentRefusal(joined.reason)) { wlConsent.refuse(joined.reason); router.refresh(); }
                                else setBookingState({ status: "error", reason: joined.reason });
                              }}
                              className="w-full text-sm bg-gray-800 hover:bg-gray-900 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white font-semibold rounded-lg py-2"
                            >
                              {wlLoading ? <><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Joining...</> : "Join waitlist"}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    <TimeSlotList
                      slots={selectedSlots}
                      selected={selectedSlot}
                      onSelect={(slot) => { setSelectedSlot(slot); clearError(); }}
                    />
                    {selectedSlot && (
                      <button
                        onClick={() => setStep(project.choosesInterviewer ? "admin" : "details")}
                        className="mt-4 w-full bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold rounded-lg py-2.5"
                      >
                        Continue
                      </button>
                    )}
                  </div>
                </div>
                </>
              )}

              {step === "admin" && selectedSlot && (
                <div className="max-w-sm mx-auto">
                  <button
                    onClick={() => { setStep("calendar"); setSelectedSlot(null); }}
                    className="flex items-center gap-1 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 mb-4"
                  >
                    <ArrowLeft className="w-4 h-4" /> Back
                  </button>
                  <div className="text-sm text-gray-500 dark:text-gray-400 mb-1">
                    {selectedSlot && `${formatDay(selectedSlot.day)} · ${selectedSlot.label}, ${tz}`}
                  </div>
                  <h3 className="font-bold text-gray-900 dark:text-gray-50 mb-4">Choose your interviewer</h3>
                  <div className="flex flex-col gap-2">
                    {(slotAdminMap?.[selectedSlot.dateKey]?.[selectedSlot.time] ?? []).map((admin) => (
                      <button
                        key={admin.id}
                        onClick={() => {
                          setSelectedAdminId(admin.id);
                          setStep("details");
                        }}
                        className={
                          "w-full text-left px-4 py-3 rounded-lg border text-sm flex items-center gap-3 transition-colors " +
                          (selectedAdminId === admin.id
                            ? "border-brand-500 bg-brand-50 dark:bg-brand-900/30"
                            : "border-gray-200 dark:border-gray-700 hover:border-brand-300 dark:hover:border-brand-600")
                        }
                      >
                        <span className="w-8 h-8 rounded-full bg-brand-100 dark:bg-brand-800 flex items-center justify-center text-xs font-semibold text-brand-700 dark:text-brand-200">
                          {admin.initials}
                        </span>
                        <span className="font-medium text-gray-900 dark:text-gray-50">{admin.name}</span>
                      </button>
                    ))}
                    {(slotAdminMap?.[selectedSlot.dateKey]?.[selectedSlot.time] ?? []).length === 0 && (
                      <p className="text-sm text-gray-400 dark:text-gray-500">No interviewers available for this slot.</p>
                    )}
                  </div>
                </div>
              )}

              {step === "details" && (
                <div className="max-w-sm mx-auto">
                  <button
                    onClick={() => { clearError(); setStep(project.choosesInterviewer ? "admin" : "calendar"); }}
                    className="flex items-center gap-1 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 mb-4"
                  >
                    <ArrowLeft className="w-4 h-4" /> Back
                  </button>
                  <div className="text-sm text-gray-500 dark:text-gray-400 mb-1">
                    {selectedSlot && `${formatDay(selectedSlot.day)} · ${selectedSlot.label}, ${tz}`}
                  </div>
                  <h3 className="font-bold text-gray-900 dark:text-gray-50 mb-4">Enter your details</h3>
                  <div className="flex flex-col gap-3">
                    <div>
                      <label htmlFor="booking-name" className="text-xs font-medium text-gray-500 dark:text-gray-400">Name</label>
                      <input
                        id="booking-name"
                        value={name}
                        onChange={(e) => { setName(e.target.value); clearError(); }}
                        placeholder="Jane Doe"
                        aria-invalid={nameError}
                        aria-describedby={nameError ? "booking-name-error" : undefined}
                        className={`w-full mt-1 text-sm border rounded-lg px-3 py-2 dark:bg-gray-800 ${nameError ? "border-red-500 dark:border-red-400" : "border-gray-300 dark:border-gray-600"}`}
                      />
                      {nameError && (
                        <p id="booking-name-error" role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{errorMessage}</p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="booking-email" className="text-xs font-medium text-gray-500 dark:text-gray-400">Email</label>
                      <input
                        id="booking-email"
                        value={email}
                        onChange={(e) => { setEmail(e.target.value); clearError(); }}
                        placeholder="jane@email.com"
                        className="w-full mt-1 text-sm border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 dark:bg-gray-800"
                      />
                    </div>
                    <div className="mt-1 flex flex-col gap-3 empty:hidden">
                      <ConsentFields consent={consent} />
                      <PrivacyLine notice={consentForm.privacy} />
                    </div>
                    <button
                      disabled={!name || !email || bookingState.status === "loading"}
                      onClick={handleConfirm}
                      className="mt-1 w-full bg-brand-500 disabled:bg-gray-300 dark:disabled:bg-gray-700 hover:bg-brand-600 text-white text-sm font-semibold rounded-lg py-2.5 flex items-center justify-center gap-2"
                    >
                      {bookingState.status === "loading" ? (
                        <><Loader2 className="w-4 h-4 animate-spin" /> Confirming...</>
                      ) : (
                        "Confirm booking"
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-8 flex flex-col items-center text-center">
            <div className="w-14 h-14 rounded-full bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center mb-4">
              <Check className="w-7 h-7 text-emerald-600 dark:text-emerald-300" />
            </div>
            <h3 className="text-xl font-bold text-gray-900 dark:text-gray-50 mb-1">You're booked, {name.split(" ")[0]}</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">{onTheirWay} on {confirmedJoinUrl || calendarInviteSent ? "their" : "its"} way to {email}.</p>

            <div className="w-full max-w-sm rounded-xl border-2 border-dashed border-brand-100 bg-brand-50/50 relative dark:border-brand-700 dark:bg-brand-700/20">
              <div className="absolute -left-3 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-gray-50 dark:bg-gray-950 border-2 border-dashed border-brand-100 dark:border-brand-700" />
              <div className="absolute -right-3 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-gray-50 dark:bg-gray-950 border-2 border-dashed border-brand-100 dark:border-brand-700" />
              <div className="p-5 text-left">
                <CompanyLogo logo={project.logo} company={project.company} className="mb-3" />
                <div className="text-xs font-semibold text-brand-500 uppercase tracking-wide mb-1">{project.company}</div>
                <div className="font-bold text-gray-900 dark:text-gray-50 mb-3">{project.name}</div>
                <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 mb-1.5">
                  <CalendarDays className="w-4 h-4 text-gray-400 dark:text-gray-500" />
                  {selectedSlot && formatDay(selectedSlot.day)}
                </div>
                <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 mb-1.5">
                  <Clock className="w-4 h-4 shrink-0 text-gray-400 dark:text-gray-500" />
                  {selectedSlot?.label} · {project.durationMinutes} min · {tz}
                </div>
                {confirmedAdminName && (
                  <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 mb-1.5">
                    <Users className="w-4 h-4 text-gray-400 dark:text-gray-500" />
                    with {confirmedAdminName}
                  </div>
                )}
                {confirmedJoinUrl ? (
                  <a
                    href={confirmedJoinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 text-sm text-brand-600 font-medium underline mt-3 pt-3 border-t border-brand-100 dark:text-brand-300 dark:border-brand-700"
                  >
                    <Video className="w-4 h-4" />
                    Join {confirmedMeetingPlatform === "zoom" ? "Zoom" : "Microsoft Teams"} meeting
                  </a>
                ) : isDemo ? (
                  <div className="flex items-start gap-2 text-sm text-gray-700 mt-3 pt-3 border-t border-brand-100 dark:text-gray-200 dark:border-brand-700">
                    <Video className="mt-0.5 w-4 h-4 shrink-0" />
                    This is a demo, so there’s no real meeting.
                  </div>
                ) : (
                  <div className="flex items-start gap-2 text-sm text-amber-600 dark:text-amber-400 font-medium mt-3 pt-3 border-t border-amber-100 dark:border-amber-700">
                    <Video className="mt-0.5 w-4 h-4 shrink-0" />
                    There’s no meeting link yet. If you don’t have one before your session, please contact {project.company}.
                  </div>
                )}
              </div>
            </div>

            <button onClick={resetAll} className="mt-6 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 underline">
              Book another session
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
