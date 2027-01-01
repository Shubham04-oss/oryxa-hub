// The person's own profile, as the hub keeps it, and their data.
import { frameChanged } from "./frame.ts";
import { hub } from "./hub.ts";

/** Times are "HH:MM". What the person has not set is "", and the page shows it so. */
export type Profile = {
  name: string;
  title?: string;
  timeZone: string;
  workStart: string;
  workEnd: string;
  quietStart: string;
  quietEnd: string;
  /** The day that they say they are away until, as 2027-01-04; "" once it has come. An older hub keeps none. */
  awayUntil?: string;
  /** Whether they want an email when something has waited for an hour. Unset where the hub sends none. */
  waitingMail?: boolean;
};

export type Settings = { profile: Profile };

export async function loadSettings(): Promise<Settings> {
  const { profile } = await hub<Settings>("GET", "profile");
  const { title, ...rest } = profile;
  // A hub that is behind this page, or rolled back, knows no title or quiet hours.
  // Omit title when the hub did not send it so saving other fields won't 400 on an older hub.
  return {
    profile: {
      ...rest,
      ...(typeof title === "string" ? { title } : {}),
      quietStart: rest.quietStart ?? "",
      quietEnd: rest.quietEnd ?? "",
    },
  };
}

export async function saveProfile(profile: Profile): Promise<void> {
  const { title, ...rest } = profile;
  const payload: Profile = title !== undefined ? { ...rest, title } : rest;
  await hub("PUT", "profile", payload);
  frameChanged();
}

const unsaved = new EventTarget();

/** What a person set did not save, and Settings is no longer there to say so; or it now has. */
export function leaveUnsaved(person: string, profile?: Profile) {
  unsaved.dispatchEvent(new CustomEvent("change", { detail: { person, profile } }));
}

/** Hears of this person's own, never of whoever was signed in before. */
export function onUnsaved(person: string, hear: (profile?: Profile) => void) {
  const listen = (event: Event) => {
    const { detail } = event as CustomEvent<{ person: string; profile?: Profile }>;
    if (detail.person === person) hear(detail.profile);
  };
  unsaved.addEventListener("change", listen);
  return () => unsaved.removeEventListener("change", listen);
}

/** Kept: making one takes far longer than using it, and a long chat asks for the day of every message. */
const writers = new Map<string, Intl.DateTimeFormat>();
/** Writes in that time zone; in this browser's own when none is set, or it doesn't know the one that is. */
function writer(zone: string | undefined, how: Intl.DateTimeFormatOptions, language = "en-GB") {
  const of = JSON.stringify([zone, how, language]);
  const known = writers.get(of);
  if (known) return known;
  let made = new Intl.DateTimeFormat(language, how);
  try {
    made = new Intl.DateTimeFormat(language, { ...how, timeZone: zone || undefined });
  } catch {
    // One that this browser does not know: the computer's own.
  }
  writers.set(of, made);
  return made;
}

const clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;

/** "14:30" in that time zone. */
export const timeIn = (zone: string, at = Date.now()) => writer(zone, clock).format(at);

/** "2026-12-22" in that time zone, which sorts and is read back as it stands. */
export const dateIn = (zone: string | undefined, at: number): string =>
  // Swedish writes a date that way.
  writer(zone, { year: "numeric", month: "2-digit", day: "2-digit" }, "sv").format(at);

/** How the app writes every date and time, in that time zone. */
export function datesIn(zone?: string, now = Date.now()) {
  const time = writer(zone, clock);
  const year = writer(zone, { year: "numeric" });
  /** With the year when that is not this one. */
  const dated = (month: "short" | "long") => (at: number) => {
    if (Number.isNaN(at)) return "";
    const [its, ours] = [year.format(at), year.format(now)];
    const day = writer(zone, { day: "numeric", month }).format(at);
    return its === ours ? day : `${day} ${its}`;
  };
  const day = dated("short");
  return {
    time: time.format,
    /** "22 Dec", or "22 Dec 2025". */
    day,
    /** "22 December", or "22 December 2025". */
    long: dated("long"),
    /** "22 Dec, 14:30" */
    when: (at: number) => day(at) && `${day(at)}, ${time.format(at)}`,
  };
}

const DAY_MS = 86_400_000;
/**
 * How someone would say the day of a moment, in that time zone: "Today", "Yesterday", "Tomorrow", "Monday"
 * for less than a week either way, and "3 October" for the rest.
 */
export function daysIn(zone?: string, now = Date.now()): (at: number) => string {
  const today = Date.parse(dateIn(zone, now));
  return (at) => {
    if (Number.isNaN(at)) return "";
    const days = Math.round((Date.parse(dateIn(zone, at)) - today) / DAY_MS);
    const near = { "-1": "Yesterday", "0": "Today", "1": "Tomorrow" }[days];
    if (near) return near;
    return Math.abs(days) < 7
      ? writer(zone, { weekday: "long" }).format(at)
      : datesIn(zone, now).long(at);
  };
}

/**
 * "until Monday", for somebody who said so, as long as that day has not begun where they are. `zone` is that of
 * whoever reads it.
 */
export function awayOf(
  { awayUntil, timeZone }: { awayUntil?: string; timeZone: string },
  zone?: string,
  now = Date.now(),
): string | undefined {
  // As the hub takes one who gave no time zone. The page may be open since before that day.
  if (!awayUntil || dateIn(timeZone || "UTC", now) >= awayUntil) return;
  const day = daysIn("UTC", Date.parse(dateIn(zone, now)))(Date.parse(awayUntil));
  return `until ${day.replace(/^To/, "to")}`;
}

/** Whether it is the person's quiet hours, which may run past midnight. */
export function isQuiet({ timeZone, quietStart, quietEnd }: Profile, at = Date.now()): boolean {
  if (!quietStart || !quietEnd) return false;
  const now = timeIn(timeZone, at);
  return quietStart <= quietEnd
    ? quietStart <= now && now < quietEnd
    : quietStart <= now || now < quietEnd;
}

/** The settings on this page as one file: not yet all of the person's data. */
export async function exportData(): Promise<Blob> {
  return new Blob([JSON.stringify(await loadSettings(), null, 2)], { type: "application/json" });
}
