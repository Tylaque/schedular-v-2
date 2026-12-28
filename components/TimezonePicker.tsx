"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cityName, clockIn, isValidTimeZone, offsetLabel } from "@/lib/timezone";
import { currentName, searchTimezones } from "@/lib/timezone-options";

export default function TimezonePicker({
  value,
  onChange,
  error,
  lockedReason,
  label = "Timezone",
  note = "All session times use this timezone.",
  openOnMount = false,
  onDismiss,
}: {
  value: string;
  onChange: (zone: string) => void;
  error?: string;
  lockedReason?: string;
  label?: string;
  /** Shown after the current time there. */
  note?: string;
  openOnMount?: boolean;
  /** Escape, or choosing the timezone already in use. */
  onDismiss?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Set after loading, so the server and browser never disagree about the time.
  const [now, setNow] = useState<Date | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const known = isValidTimeZone(value);
  const shown = !known ? value : value === "UTC" ? "UTC" : `${cityName(currentName(value))} (${offsetLabel(value, now ?? undefined)})`;
  const options = useMemo(() => (open ? searchTimezones(query, now ?? undefined) : []), [open, query, now]);
  const activeOption = options[Math.min(active, options.length - 1)];

  // Scroll only the list, never the page: centre the current choice on opening,
  // then keep the highlighted one in view.
  const wasOpen = useRef(false);
  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>('[data-active="true"]');
    if (open && list && item) {
      const top = item.offsetTop;
      const bottom = top + item.offsetHeight;
      if (!wasOpen.current) list.scrollTop = top - (list.clientHeight - item.offsetHeight) / 2;
      else if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
    wasOpen.current = open;
  }, [open, active, query]);

  useEffect(() => {
    if (!openOnMount) return;
    inputRef.current?.focus();
    show();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function show() {
    if (open || lockedReason) return;
    setQuery("");
    setActive(Math.max(0, searchTimezones("").findIndex((o) => o.zone === currentName(value))));
    setOpen(true);
  }

  function choose(zone: string) {
    setOpen(false);
    if (zone !== currentName(value)) onChange(zone);
    else onDismiss?.();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => Math.max(0, Math.min(options.length - 1, i + step)));
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      if (activeOption) choose(activeOption.zone);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
      onDismiss?.();
    }
  }

  const describedBy = "timezone-help" + (error ? " timezone-error" : "");

  return (
    <div>
      <label htmlFor="timezone" className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</label>
      <div className="relative mt-1">
        <input
          ref={inputRef}
          id="timezone"
          role="combobox"
          aria-expanded={open}
          aria-controls="timezone-list"
          aria-autocomplete="list"
          aria-activedescendant={open && activeOption ? `tz-${activeOption.zone}` : undefined}
          aria-describedby={describedBy}
          aria-invalid={!!error}
          autoComplete="off"
          spellCheck={false}
          disabled={!!lockedReason}
          value={open ? query : shown}
          placeholder="Type a city or country"
          onClick={show}
          onChange={(e) => {
            // Typing over the closed field starts a new search.
            setQuery(open ? e.target.value : e.target.value.replace(shown, ""));
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          onBlur={() => setOpen(false)}
          className="w-full text-sm border border-gray-300 rounded-lg pl-3 pr-9 py-2 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed dark:border-gray-600 dark:disabled:bg-gray-800 dark:disabled:text-gray-400"
        />
        <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        {open && (
          <ul
            ref={listRef}
            id="timezone-list"
            role="listbox"
            aria-label="Timezones"
            className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-gray-200 bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900"
          >
            {options.map((o, i) => (
              <li
                key={o.zone}
                id={`tz-${o.zone}`}
                role="option"
                aria-selected={o.zone === currentName(value)}
                data-active={o === activeOption}
                // Keep focus in the search box while choosing.
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => { if (i !== active) setActive(i); }}
                onClick={() => choose(o.zone)}
                className={
                  "flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-1.5 text-sm " +
                  (o === activeOption ? "bg-brand-50 dark:bg-brand-700/40" : "")
                }
              >
                <span className="min-w-0">
                  <span className={"block text-gray-900 dark:text-gray-50 " + (o.zone === currentName(value) ? "font-semibold" : "")}>{o.city}</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">{o.place}</span>
                </span>
                <span className="shrink-0 text-right text-xs text-gray-500 dark:text-gray-400">
                  <span className="block">{o.time}</span>
                  <span className="block">{o.offset}</span>
                </span>
              </li>
            ))}
            {options.length === 0 && (
              <li role="presentation" className="px-3 py-3 text-sm text-gray-500 dark:text-gray-400">
                No match. Try the nearest big city.
              </li>
            )}
          </ul>
        )}
      </div>
      <div id="timezone-help" className="mt-1 space-y-1 text-xs">
        {!known && value && (
          <p className="text-amber-700 dark:text-amber-300">
            We don&apos;t recognise “{value}”, so times are treated as UTC.{lockedReason ? "" : " Please choose a timezone from the list."}
          </p>
        )}
        {lockedReason ? (
          <p className="text-gray-500 dark:text-gray-400">{lockedReason}</p>
        ) : known && now ? (
          <p className="text-gray-500 dark:text-gray-400">It&apos;s {clockIn(value, now)} there now.{note && ` ${note}`}</p>
        ) : null}
      </div>
      {error && <p id="timezone-error" className="text-xs text-red-600 mt-1 dark:text-red-300">{error}</p>}
    </div>
  );
}
