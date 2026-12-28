import { cityName, clockIn, isValidTimeZone, offsetLabel } from "@/lib/timezone";

export type TimezoneOption = { zone: string; city: string; place: string; offset: string; time: string };
type Entry = Pick<TimezoneOption, "zone" | "city" | "place"> & { search: string };

// Some browsers still list places under an older spelling.
const CURRENT_NAME: Record<string, string> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
};

// Common searches that aren't in the timezone's own name.
const ALSO_KNOWN_AS: Record<string, string> = {
  "America/New_York": "usa united states est edt washington boston miami atlanta",
  "America/Chicago": "usa united states cst cdt texas dallas houston",
  "America/Denver": "usa united states mst mdt colorado utah",
  "America/Phoenix": "usa united states arizona",
  "America/Los_Angeles": "usa united states pst pdt california san francisco seattle",
  "America/Anchorage": "usa united states alaska",
  "Pacific/Honolulu": "usa united states hawaii",
  "America/Toronto": "canada ottawa",
  "America/Vancouver": "canada",
  "Europe/London": "uk england britain scotland wales gmt bst",
  "Asia/Kolkata": "ist mumbai delhi bangalore bengaluru chennai hyderabad",
  "Asia/Shanghai": "beijing",
  "Australia/Sydney": "canberra",
  "Africa/Johannesburg": "cape town pretoria durban",
  "Africa/Lagos": "abuja",
  "America/Sao_Paulo": "brasilia rio de janeiro",
  UTC: "gmt universal",
};

const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function currentName(zone: string): string {
  const name = CURRENT_NAME[zone];
  return name && isValidTimeZone(name) ? name : zone;
}

function genericName(zone: string, timeZoneName: "shortGeneric" | "longGeneric"): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName })
      .formatToParts(0).find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return ""; // older browsers: search by city still works
  }
}

let entries: Entry[] | null = null;

function allEntries(): Entry[] {
  if (entries) return entries;
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    zones = ["Africa/Nairobi", ...Object.keys(ALSO_KNOWN_AS)];
  }
  const names = new Set(["UTC", ...zones.map(currentName).filter(isValidTimeZone)]);
  entries = [...names].map((zone) => {
    const city = cityName(zone);
    // Usually the country, as in "Kenya Time".
    const country = /^(.+) Time$/.exec(genericName(zone, "shortGeneric"))?.[1];
    const known = ALSO_KNOWN_AS[zone] ?? "";
    const place = zone === "UTC" ? "Universal time"
      : known.startsWith("usa") ? "United States"
      : known.startsWith("canada") ? "Canada"
      : country && country !== city ? country : zone.split("/")[0];
    const search = plain([zone.replace(/[_/]/g, " "), city, place, genericName(zone, "longGeneric"), known].join(" "));
    return { zone, city, place, search };
  }).sort((a, b) => a.city.localeCompare(b.city));
  return entries;
}

/** Matching timezones by city, country, common name or offset. Best matches first. */
export function searchTimezones(query: string, now = new Date()): TimezoneOption[] {
  const wanted = plain(query).trim();
  const words = wanted.split(/[\s,/_]+/).filter(Boolean);
  const matches = allEntries()
    .map((e) => ({ ...e, offset: offsetLabel(e.zone, now), time: clockIn(e.zone, now) }))
    .filter((e) => words.every((w) => /^(gmt|utc)?[+-]\d/.test(w)
      ? e.offset.toLowerCase() === w.replace(/^(gmt|utc)?/, "gmt")
      : ` ${e.search}`.includes(` ${w}`)));
  if (wanted) {
    const rank = (e: Entry) => {
      const names = [plain(e.city), plain(e.place)];
      if (names.includes(wanted) || (ALSO_KNOWN_AS[e.zone] ?? "").split(" ").includes(wanted)) return 0;
      return names.some((name) => name.startsWith(wanted)) ? 1 : e.zone in ALSO_KNOWN_AS ? 2 : 3;
    };
    matches.sort((a, b) => rank(a) - rank(b));
  }
  return matches.map(({ zone, city, place, offset, time }) => ({ zone, city, place, offset, time }));
}

/** The timezone this device is set to, or null if it isn't one we offer. Browser only. */
export function deviceTimezone(): string | null {
  const zone = currentName(Intl.DateTimeFormat().resolvedOptions().timeZone ?? "");
  if (["UTC", "GMT", "Etc/UTC", "Etc/GMT"].includes(zone)) return "UTC";
  return isValidTimeZone(zone) ? zone : null;
}
