// What the app frame shows around every page.
import { useSyncExternalStore } from "react";
import { hub } from "./hub.ts";

/** Fires after a saved change the frame shows (an agent paused, a name chosen), so it reloads. */
export const frameChanges = new EventTarget();
const tell = () => frameChanges.dispatchEvent(new Event("change"));
/** The same for the app's other windows, as the small one under the menu bar: an answer there is news here. */
const windows = new BroadcastChannel("oryxa.frame");
windows.onmessage = tell;
export const frameChanged = () => {
  tell();
  windows.postMessage(null);
};

export type Frame = {
  /** The name the person chose; null until they choose one, and the frame shows their email. */
  displayName: string | null;
  /** What waits for their yes or answer, in every conversation. */
  inboxCount: number;
  /** The newest of it, by its kind and its agent's name alone. An older hub does not say. */
  waiting?: readonly {
    id: string;
    kind: "approval" | "question";
    agent: string;
    conversationId: string | null;
    /** The chat that asked for it, where the conversation is a job's. */
    askedIn?: string;
  }[];
  /** Whose turns run right now, and in which chat, if in one of the app's. An older hub does not say. */
  working?: readonly {
    agent: string;
    conversationId: string | null;
    askedIn?: string;
    /** What the chat or the job is called; none for the main chat. An older hub does not say. */
    title?: string;
    /** How far a job says it is: 31 of 37. */
    progress?: { done: number; of: number };
    /** Its last step was on the screen of the cloud computer. An older hub does not say. */
    computer?: true;
  }[];
  /**
   * The chats whose last turn ended and that they have not looked at since, newest first, with its
   * agent's id and name. `long` when it is worth a notification. An older hub does not say.
   */
  unseen?: readonly {
    conversationId: string;
    agent: string;
    name: string;
    turn: string;
    /** When it ended, by eve's clock. */
    at: string;
    failed: boolean;
    long: boolean;
    /** The hub posted a reminder. An older hub does not say. */
    reminder?: boolean;
  }[];
  /** The chat that the newest brief was made in, which is another each time. */
  brief?: string | null;
  /** The main chat, once that brief was said there. An older hub does not say. */
  briefIn?: string;
  /** Set where the organization has chats that people share. */
  shared?: true;
  /** The Mac app gets the files of a message for their own Claude or Codex. An older hub does not say. */
  filesToMac?: true;
};

/** The Dock badge for an open count: a whole number from 0 to 999; anything else sets none. */
export function dockBadge(count: unknown): number | undefined {
  return typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 999
    ? count
    : undefined;
}

export const loadFrame = () => hub<Frame>("GET", "frame");

let zone: string | undefined;
const zones = new EventTarget();
const keep = (next?: string) => {
  zone = next;
  zones.dispatchEvent(new Event("change"));
};

/** For someone who has just signed in: what is kept can be the last person's. */
export const forgetTimeZone = () => keep();

/** The person's own time zone, or unset: none given yet, or one this browser does not know. */
export async function loadTimeZone(): Promise<string | undefined> {
  const { profile } = await hub<{ profile: { timeZone: string } }>("GET", "profile");
  keep(known(profile.timeZone));
  return zone;
}

function known(name: string): string | undefined {
  if (!name) return undefined;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** What it was when it was last read: the frame reads it, and again after every change. */
export const timeZoneNow = () => zone;

const listen = (tell: () => void) => {
  zones.addEventListener("change", tell);
  return () => zones.removeEventListener("change", tell);
};
export const useTimeZone = () => useSyncExternalStore(listen, timeZoneNow, timeZoneNow);

/** Real: the agent's own health route, through the same origin as every other agent call. */
export async function hubReachable(): Promise<boolean> {
  try {
    return (await fetch("/eve/v1/health")).ok;
  } catch {
    return false;
  }
}
