"use client";

import { useRef, useState } from "react";
import { Globe } from "lucide-react";
import TimezonePicker from "@/components/TimezonePicker";
import { zoneLabel } from "@/lib/timezone";

/** "Times are shown in Nairobi time (GMT+3) · Change" */
export default function TimesShownIn({ zone, at, onChange }: { zone: string; at?: Date; onChange: (zone: string) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  return (
    <div className="text-sm text-gray-700 dark:text-gray-200">
      <div className="flex items-start gap-2">
        <Globe aria-hidden="true" className="mt-0.5 w-4 h-4 shrink-0 text-gray-400 dark:text-gray-500" />
        <p>
          Times are shown in {zoneLabel(zone, at)} ·{" "}
          <button
            ref={button}
            type="button"
            aria-expanded={open}
            aria-label="Change timezone"
            onClick={() => setOpen(!open)}
            className="-my-2 py-2 font-medium text-brand-600 underline hover:text-brand-700 dark:text-brand-300"
          >
            Change
          </button>
        </p>
      </div>
      {open && (
        <div className="mt-2">
          <TimezonePicker label="Your timezone" note="" value={zone} openOnMount onDismiss={close} onChange={(z) => { onChange(z); close(); }} />
        </div>
      )}
    </div>
  );
}
