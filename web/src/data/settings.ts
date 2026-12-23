// The person's own profile, as the hub keeps it, and their data.
import { NotAvailable } from "../ui.tsx";
import { frameChanged } from "./frame.ts";
import { hub } from "./hub.ts";

/** Times are "HH:MM". What the person has not set is "", and the page shows it so. */
export type Profile = {
  name: string;
  timeZone: string;
  workStart: string;
  workEnd: string;
  quietStart: string;
  quietEnd: string;
};

export type Settings = { profile: Profile };

export async function loadSettings(): Promise<Settings> {
  const { profile } = await hub<Settings>("GET", "profile");
  // A hub that is behind this page, or rolled back, knows no quiet hours.
  return {
    profile: { ...profile, quietStart: profile.quietStart ?? "", quietEnd: profile.quietEnd ?? "" },
  };
}

export async function saveProfile(profile: Profile): Promise<void> {
  await hub("PUT", "profile", profile);
  frameChanged();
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
