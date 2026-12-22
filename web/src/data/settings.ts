// The person's own profile, reach, quiet hours and data.
import { NotAvailable } from "../ui.tsx";
import { frameChanged } from "./frame.ts";
import { hub } from "./hub.ts";
import { pause } from "./stand-in.ts";

export type Profile = {
  name: string;
  timeZone: string;
  workStart: string;
  workEnd: string;
  quietStart: string;
  quietEnd: string;
};

export type QuietHours = { start: string; end: string };

export type Settings = {
  profile: Profile;
  quietHours: QuietHours;
};

// ponytail: quiet hours stay in this module's memory: the hub has no home for them until the owner
// confirms them. Export and delete are not designed yet (ORY-377).
let quietHours: QuietHours = { start: "21:00", end: "08:00" };
let lastName: string | null = null;

export async function loadSettings(): Promise<Settings> {
  const { profile } = await hub<{ profile: Profile }>("GET", "profile");
  lastName = profile.name || null;
  return {
    // A suggestion until saved: the hub holds no time zone until the person gives one.
    profile: { ...NO_QUIET, ...profile, timeZone: profile.timeZone || browserTimeZone() },
    quietHours: { ...quietHours },
  };
}

const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// ponytail: the hub refuses a profile with quiet hours until it keeps them (ORY-398), so they are
// not sent yet.
const NO_QUIET = { quietStart: "", quietEnd: "" };

export async function saveProfile({ quietStart, quietEnd, ...profile }: Profile): Promise<void> {
  await hub("PUT", "profile", profile);
  lastName = profile.name.trim() || null;
  frameChanged();
}

export async function saveQuietHours(next: QuietHours): Promise<void> {
  await pause();
  quietHours = next;
}

/** The settings on this page as one file: not yet all of the person's data. */
export async function exportData(): Promise<Blob> {
  return new Blob([JSON.stringify(await loadSettings(), null, 2)], { type: "application/json" });
}

/** Refused until the hub can delete: the page must never say data is gone when it is not. */
export async function deleteData(): Promise<void> {
  throw new NotAvailable();
}

/**
 * The name the person chose, as last loaded or saved here; null until they choose one.
 * @deprecated The frame reads it from the hub (`loadFrame`).
 */
export const chosenName = () => lastName;
