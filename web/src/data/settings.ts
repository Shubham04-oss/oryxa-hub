// The person's own profile, as the hub keeps it, and their data.
import { NotAvailable } from "../ui.tsx";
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

/** "14:30" in that time zone; in this browser's own when none is set, or it doesn't know the one that is. */
export function timeIn(zone: string, at = Date.now()): string {
  const read = (timeZone?: string) =>
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone,
    }).format(at);
  try {
    return read(zone || undefined);
  } catch {
    return read();
  }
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

/** Refused until the hub can delete: the page must never say data is gone when it is not. */
export async function deleteData(): Promise<void> {
  throw new NotAvailable();
}
