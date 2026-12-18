// The person's own profile, reach, quiet hours and data.
import { pause } from "./stand-in.ts";

export type Profile = {
  name: string;
  timeZone: string;
  workStart: string;
  workEnd: string;
};

export type QuietHours = { start: string; end: string };

export type Settings = {
  profile: Profile;
  quietHours: QuietHours;
  organizationName: string;
};

export const settingsAreStandIn = true;

let settings: Settings = {
  profile: {
    name: "",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    workStart: "09:00",
    workEnd: "18:00",
  },
  quietHours: { start: "21:00", end: "08:00" },
  organizationName: "Stand-in organization",
};

export async function loadSettings(): Promise<Settings> {
  await pause();
  return structuredClone(settings);
}

export async function saveProfile(profile: Profile): Promise<void> {
  await pause();
  settings = { ...settings, profile };
}

export async function saveQuietHours(quietHours: QuietHours): Promise<void> {
  await pause();
  settings = { ...settings, quietHours };
}

/** The person's data as one file. */
export async function exportData(): Promise<Blob> {
  await pause();
  return new Blob([JSON.stringify(settings, null, 2)], { type: "application/json" });
}

export async function deleteData(): Promise<void> {
  await pause();
}

/** The name the person chose, for the frame; null until they choose one. */
export const chosenName = () => settings.profile.name || null;
