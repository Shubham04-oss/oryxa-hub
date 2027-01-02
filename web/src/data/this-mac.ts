// What the Mac app tells the page, through its bridge (desktop/src/mac-preload.ts), and who the person
// picked to answer. In a browser, and in an older Mac app, there is no bridge: no tab and no pick.
import { timeZoneNow } from "./frame.ts";
import { datesIn } from "./settings.ts";

/** The AI apps the agent can run on, on the person's own plan. One not here can't be picked anywhere. */
export const APPS = ["claude", "codex"] as const;
export type App = (typeof APPS)[number];

/** Whether the person's own app can answer. */
export type Check = {
  status: "ready" | "not_installed" | "too_old" | "signed_out" | "limit";
  /** The plan's name, such as "Max"; Codex gives none. Not shown: the owner's call. */
  plan?: string;
  /** When a used-up plan comes back, if the app says. */
  until?: string;
};

/** The shortcut for Quick ask from any app, and those to pick from. */
export type Shortcut = {
  value: string;
  /** Another app holds it, so it does nothing. */
  taken: boolean;
  choices: { value: string; name: string }[];
};

/** The servers that the person set up in their own AI apps, each with the app, and what they may do unasked. */
export type OwnTools = {
  /** As the Mac's own menu calls it: "Ask every time". */
  allows: string;
  found: readonly { name: string; from: string }[];
};

/** A skill that the person has in one of their AI apps. `hash` is there for those that were asked about. */
export type MacSkill = { name: string; description: string; from: string; hash?: string };

/** The page that shows in the app's own Browser (desktop/src/browser.ts). */
export type MacPage = {
  whose: "person" | "agent";
  /** The other of the two has a page open too. */
  other: boolean;
  url: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  /** It did not open. */
  failed: boolean;
  /**
   * The page an agent has open, whether it shows or not: the eve session it works in, and `busy` while a
   * step runs there and for a minute after. An app before 0.7.0 does not say.
   */
  agent?: { session: string; url: string; busy: boolean } | null;
};

/**
 * The app's own Browser. Its page is drawn by the app, over this one, and never read here. Of the agent's
 * there is a small picture.
 */
export type MacBrowserBridge = {
  /** Tells of the page now and at every change, until the function it gives back is called. */
  watch(tell: (now: MacPage | null) => void): () => void;
  /** True when the link opened here, false when it went to the person's own browser. */
  open(link: string): Promise<boolean>;
  /** Opens an address, or a search. False when it is nothing to open. */
  go(typed: string): Promise<boolean>;
  /** `focus` gives the page the keys. */
  act(what: "back" | "forward" | "reload" | "stop" | "outside" | "focus"): Promise<void>;
  /** Where on this page it is drawn; null for nowhere. */
  place(at: { x: number; y: number; width: number; height: number } | null): Promise<void>;
  /** Shows the person's own page, or their agent's. */
  show(whose: MacPage["whose"]): Promise<void>;
  /** 0.7.0: how the agent's page looks now, as the address of a small picture; null without one. */
  picture?(): Promise<string | null>;
};

/** Those marked `?` are missing from the Mac app's first versions, which show this same page. */
export type ThisMac = {
  version(): Promise<string>;
  /** Looks at the app again. Can take a second. */
  check(app: App): Promise<Check>;
  /** Opens the app's own sign-in in the browser. Over when the person is done: minutes, maybe. */
  signIn(app: App): Promise<Check>;
  /** The workspace folder, with "~" for the person's home. */
  workspace?(): Promise<string>;
  openWorkspace(): Promise<void>;
  /** The Mac's own dialog to pick another. Null when they cancel; `error` says why it may not be. */
  chooseWorkspace?(): Promise<{ path: string } | { error: string } | null>;
  /** After 0.8.0. */
  ownTools?(): Promise<OwnTools>;
  /** After 0.9.0: their own skills, those in `names` with their hash. */
  skills?(names: readonly string[]): Promise<readonly MacSkill[]>;
  /** Asks them on the Mac itself, then hands over the texts of one; null when they said no. */
  copySkill?(name: string): Promise<readonly { path: string; text: string }[] | null>;
  /** The Mac's own menu to pick what they may do, and how it stands after. This page can't pick it. */
  chooseOwnTools?(): Promise<OwnTools>;
  shortcut?(): Promise<Shortcut>;
  setShortcut?(value: string): Promise<Shortcut>;
  opensAtLogin(): Promise<boolean>;
  openAtLogin(on: boolean): Promise<void>;
  browser?: MacBrowserBridge;
  /**
   * Mac app 0.7.0 and later: the window's own frost, controls and menus follow this look, and so does
   * `prefers-color-scheme` here. Kept for the next start; dark until it was said once.
   */
  setLook?(look: Appearance): Promise<void>;
  /** 0.7.0: where this page draws the window's three buttons, from its corner; 18, 17 until it was said. */
  placeButtons?(at: { x: number; y: number }): Promise<void>;
  /** 0.7.0: what the person's own app can answer with, its default first. */
  models?(app: App): Promise<readonly Model[]>;
  /** 0.7.0: what is used of the person's own plan, as their app says it; null when it does not. */
  usage?(app: App): Promise<PlanUse | null>;
  /**
   * 0.7.0: the Mac's own menu at the pointer, or at a place in this page, as under the button that was
   * pressed with a key. The id that was picked, or null. Up to 60 lines of up to 200 characters.
   */
  menu?(
    items: readonly MacMenuItem[],
    at?: { readonly x: number; readonly y: number },
  ): Promise<string | null>;
  /** 0.7.0: only for the page /menu-bar, in the small window under the menu bar's icon. */
  menuBar?: MacMenuBar;
};

/**
 * The small window under the menu bar's icon. It is the frost itself, 372 wide with the Mac's own corners
 * and shadow, so its page draws neither, and is see-through. It shows once `fit` was called, gets the
 * window's `focus` event each time it opens, and closes by Escape or a click elsewhere. A link in it opens
 * in the app's own window, as `open` does.
 */
type MacMenuBar = {
  /** So high is the page, in pixels: at once, and whenever that changes. */
  fit(height: number): Promise<void>;
  /** Opens one of the web app's pages, by its path, or without one the app as it was left. This window closes. */
  open(path?: string): Promise<void>;
  /** Quits the app. */
  quit(): Promise<void>;
};

/** Light, dark, or whichever the Mac has at the moment. */
export type Appearance = "light" | "dark" | "mac";

export type Model = {
  id: string;
  /** "Opus 5.6", as the app itself calls it. */
  name: string;
  /** From the least to the most; empty where it can't be picked. */
  efforts: readonly string[];
};

/** `used` from 0 to 100, and when it starts again. */
export type PlanPart = { used: number; until?: string };
export type PlanUse = {
  session?: PlanPart;
  week?: PlanPart;
  /** The week of one model alone, where the plan counts it apart. */
  models?: readonly (PlanPart & { name: string })[];
  /** When the app said so. */
  at: string;
};

/** `danger` has no colour in the Mac's own menus, which have none: it is for a menu that we draw. */
type MacMenuItem =
  { id: string; label: string; off?: boolean; danger?: boolean } | { separator: true };

declare global {
  interface Window {
    thisMac?: ThisMac;
  }
}

/**
 * Where a Mac app that can't change it keeps what the agent makes, and any other to begin with:
 * desktop/src/settings.ts.
 */
export const firstWorkspace = "~/Oryxa/Workspace";

/** Where people download the Oryxa Hub macOS app. */
export const MAC_DOWNLOAD_URL = "https://github.com/Shubham04-oss/oryxa-hub/releases/latest";

/** Whether this page is running inside the Oryxa Hub Mac app rather than a regular browser. */
export function isMacApp(): boolean {
  return (
    (typeof document !== "undefined" && document.documentElement.classList.contains("mac-app")) ||
    (typeof window !== "undefined" && window.thisMac !== undefined)
  );
}

/** A Mac app from before 0.7.0: its window and its menus are those of the look before this one. */
export function isOldMac(): boolean {
  const [, minor] = /OryxaHubMac\/0\.(\d+)/.exec(navigator.userAgent) ?? [];
  return minor !== undefined && Number(minor) < 7;
}

/** Who answers a message: the person's own Claude or Codex on this Mac, or the hub's own model. */
export type Seat = App | "cloud";

/** Where their own Claude or Codex runs commands and keeps files: this Mac, or the cloud computer. */
export type Work = "mac" | "cloud";

/**
 * Who answers in the place of the one they picked, whose plan is used up: until then, if it is known. Our
 * cloud, unless it is `to` another app of theirs.
 */
export type Lent = { until?: string; to?: App };

/** Once a plan is used up: they are asked, or it waits until that is back, or this one goes on. */
export type Spent = "ask" | "wait" | App;

/** What they picked of one app: which of its models, and how long that thinks. Unset, the app decides. */
export type Like = { model?: string; effort?: string };
export type Likes = Partial<Record<App, Like>>;

/** Who answers a message, where that one works, and with what, as picked when Send was pressed. */
export type To = { seat: Seat; work: Work } & Like;

/** The same for the hub. For our cloud nothing is said, unless they had picked one that is `gone`. */
export const seatHeaders = (
  { seat, work, model, effort }: To,
  gone?: string,
): Record<string, string> | undefined =>
  seat === "cloud"
    ? gone
      ? { "x-oryxa-seat": gone }
      : undefined
    : {
        "x-oryxa-seat": seat,
        ...(work === "mac" && { "x-oryxa-work": work }),
        ...(model && { "x-oryxa-model": model }),
        ...(effort && { "x-oryxa-effort": effort }),
      };

const KEY = "oryxa.seat";

type Written = { seat?: unknown; work?: unknown; lent?: Lent; likes?: Likes; spent?: unknown };
function kept(person: string): Written {
  if (!window.thisMac || !person) return {};
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return kept?.person === person ? kept : {};
  } catch {
    return {};
  }
}

/** What this person picked here. Our cloud until they pick, and always where there is no bridge. */
export function keptSeat(person: string): Seat {
  const { seat } = kept(person);
  return APPS.find((app) => app === seat) ?? "cloud";
}
/** One picked here that is not offered: the hub is told of it and refuses, until they pick again. */
export function keptGone(person: string): string | undefined {
  const { seat } = kept(person);
  return typeof seat === "string" && seat !== keptSeat(person) ? seat : undefined;
}
/** For one that can answer: our cloud never stands in for itself. */
export const keptLent = (person: string): Lent | undefined =>
  keptSeat(person) === "cloud" ? undefined : kept(person).lent;
export const keptLikes = (person: string): Likes => kept(person).likes ?? {};
const keptSpent = (person: string): Spent => {
  const { spent } = kept(person);
  return spent === "wait" ? spent : (APPS.find((app) => app === spent) ?? "ask");
};

/**
 * What an app answers with, of the models that it has: the one they picked and else its first, `now`, and
 * what of the pick goes along with a message. While its models are not known the Mac looks at the pick
 * itself; one that has gone since is not sent.
 */
export function likedOf(
  models: readonly Model[] | undefined,
  like: Like = {},
): Like & { now?: Model } {
  if (!models?.length) return { ...like };
  const picked = models.find(({ id }) => id === like.model);
  const now = picked ?? models[0];
  const effort = now.efforts.find((one) => one === like.effort);
  return { now, ...(picked && { model: picked.id }), ...(effort && { effort }) };
}

/** A plan that is used up: whose, and until when, if that is known. */
type UsedUp = Lent & { app: App };
/** The one that our cloud stands in for, if it does. */
export function keptUsedUp(person: string): UsedUp | undefined {
  const app = keptSeat(person);
  const lent = keptLent(person);
  return lent && app !== "cloud" ? { ...lent, app } : undefined;
}

/** Whether this time has come. Never for one that is missing, or that we can't read. */
export const hasCome = (time: string | undefined) => Date.parse(time ?? "") <= Date.now();

/**
 * Who the next message goes to: the one picked, or our cloud while it stands in. It finishes what it
 * writes when the time comes, for they switched nothing.
 */
export const answering = ({ seat, lent }: { seat: Seat; lent?: Lent }, writer?: Seat): Seat => {
  const other = lent?.to ?? "cloud";
  return lent && (writer === other || !hasCome(lent.until)) ? other : seat;
};

/**
 * The cloud computer until they pick this Mac. An app without a Browser is too old to work anywhere but
 * on its Mac, so it has no pick, and nothing is said of one.
 */
export const canPickWork = () => window.thisMac?.browser !== undefined;
export const keptWork = (person: string): Work =>
  canPickWork() && kept(person).work === "mac" ? "mac" : "cloud";

/** A browser that keeps nothing forgets them with the page: the picks still count until then. */
export function keepSeat(
  person: string,
  seat: Seat,
  work: Work,
  lent?: Lent,
  likes: Likes = keptLikes(person),
  spent: Spent = keptSpent(person),
): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ person, seat, work, lent, likes, spent }));
  } catch {}
}

/** All that is picked of who answers. */
export type Picks = { seat: Seat; work: Work; lent?: Lent; likes: Likes; spent: Spent };
export const keptPicks = (person: string): Picks => ({
  ...{ seat: keptSeat(person), work: keptWork(person), lent: keptLent(person) },
  ...{ likes: keptLikes(person), spent: keptSpent(person) },
});

/** What a pick makes of what is kept. Another one ends that someone stands in; the one that does goes on. */
export const picking = (now: Picks, seat: Seat, work: Work): Picks =>
  now.lent && seat === (now.lent.to ?? "cloud") ? now : { ...now, seat, work, lent: undefined };

const picks = new EventTarget();
/** Keeps what was picked away from the open chat, as in Settings over it, and has that go on with it. */
export function pickFor(person: string, next: Picks): void {
  keepSeat(person, next.seat, next.work, next.lent, next.likes, next.spent);
  picks.dispatchEvent(new CustomEvent("change", { detail: { person, next } }));
}
/** Hears of this person's own, never of whoever was signed in before. */
export function onPicked(person: string, hear: (next: Picks) => void): () => void {
  const listen = (event: Event) => {
    const { detail } = event as CustomEvent<{ person: string; next: Picks }>;
    if (detail.person === person) hear(detail.next);
  };
  picks.addEventListener("change", listen);
  return () => picks.removeEventListener("change", listen);
}

/** Called on sign-out, which nothing here may stop. */
export function forgetSeat(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}

/** What this page knows of one. `again`: the person has it looked at again, and this is from before. */
export type Look = (Check | { status: "checking" | "signing" | "no_answer" }) & { again?: true };
export type Looks = Readonly<Record<App, Look>>;

const unknown: Looks = { claude: { status: "checking" }, codex: { status: "checking" } };
/**
 * What an app says of itself. Unset until it has, and always in a Mac app before 0.7.0; no models and null are
 * of one that was asked and does not say.
 */
export type Own = { models?: readonly Model[]; use?: PlanUse | null };
type Known = {
  looks: Looks;
  own: Partial<Record<App, Own>>;
  /** The newest look at each that is still under way. */
  asked: Partial<Record<App, symbol>>;
  usedUp?: UsedUp;
  tell: Set<() => void>;
};
/** Once for the whole page, by the Mac that said so: Settings and every conversation draw from it. */
const known = new WeakMap<ThisMac, Known>();

function knownOf(mac: ThisMac): Known {
  const now = known.get(mac) ?? { looks: unknown, own: {}, asked: {}, tell: new Set() };
  known.set(mac, now);
  return now;
}

export const looksOf = (mac: ThisMac | undefined): Looks => (mac ? knownOf(mac).looks : unknown);

const nothing: Own = {};
export const ownOf = (mac: ThisMac | undefined, app: App | undefined): Own =>
  (mac && app && knownOf(mac).own[app]) || nothing;

/** For a message from a page that has no chat of its own: to whoever they picked last, as they picked it. */
export function keptHeaders(person: string): Record<string, string> | undefined {
  const seat = answering({ seat: keptSeat(person), lent: keptLent(person) });
  const like = seat === "cloud" ? {} : keptLikes(person)[seat];
  const { model, effort } = likedOf(
    seat === "cloud" ? undefined : ownOf(window.thisMac, seat).models,
    like,
  );
  return seatHeaders({ seat, work: keptWork(person), model, effort }, keptGone(person));
}

/**
 * Has the app say what it can answer with, and with `use` what is used of the plan. It is started for
 * that, so the models alone are asked for once; the Mac keeps an answer for a minute.
 */
export async function learnOwn(mac: ThisMac, app: App, use = false): Promise<void> {
  const note = (more: Own) => {
    const now = knownOf(mac);
    now.own = { ...now.own, [app]: { ...now.own[app], ...more } };
    for (const listener of now.tell) listener();
  };
  await Promise.all([
    (use || !ownOf(mac, app).models?.length) &&
      mac.models?.(app).then(
        (models) => note({ models }),
        // What it has said before is still so.
        () => note({ models: ownOf(mac, app).models ?? [] }),
      ),
    // One that does not say it now may have said it before, and that is old.
    use &&
      mac.usage?.(app).then(
        (use) => note({ use }),
        () => note({ use: null }),
      ),
  ]);
}

/** The part of the plan that is nearest to its end. That of one model alone counts while it answers. */
export function nearestEnd(
  use: PlanUse | null | undefined,
  model?: Model,
): (PlanPart & { name: string }) | undefined {
  const { session, week, models = [] } = use ?? {};
  const parts = [
    ...(session ? [{ ...session, name: "Session" }] : []),
    ...(week ? [{ ...week, name: "Week" }] : []),
    ...models.flatMap((one) =>
      model?.name.startsWith(one.name) ? [{ ...one, name: `Week, ${one.name}` }] : [],
    ),
  ];
  return parts.reduce<(typeof parts)[number] | undefined>(
    (most, one) => (most && most.used >= one.used ? most : one),
    undefined,
  );
}

export const usedUpOf = (mac: ThisMac | undefined) => mac && knownOf(mac).usedUp;

/** What the open chat knows of a used-up plan: the Mac forgets, at once or when it is started again. */
export function noteUsedUp(mac: ThisMac | undefined, usedUp: UsedUp | undefined): void {
  if (!mac) return;
  const now = knownOf(mac);
  now.usedUp = usedUp;
  for (const listener of now.tell) listener();
}

/** Calls back at every change; returns the way to stop listening. */
export function onLooks(mac: ThisMac | undefined, listener: () => void): () => void {
  if (!mac) return () => {};
  const { tell } = knownOf(mac);
  tell.add(listener);
  return () => tell.delete(listener);
}

function learn(mac: ThisMac, app: App, look: Look): void {
  const now = knownOf(mac);
  now.looks = { ...now.looks, [app]: look };
  for (const listener of now.tell) listener();
}

/** Has the Mac look at one again. `told`: the person asked for it, and is shown that it is under way. */
export async function check(mac: ThisMac, app: App, told = false): Promise<void> {
  const now = knownOf(mac);
  const mine = Symbol();
  now.asked[app] = mine;
  const before = now.looks[app];
  if (told && before.status !== "signing") learn(mac, app, { ...before, again: true });
  const look = await mac.check(app).catch(() => ({ status: "no_answer" as const }));
  // A slow answer never takes a newer one's place.
  if (mine !== now.asked[app]) return;
  now.asked[app] = undefined;
  // How a sign-in goes is its own to say, unless it went well some other way.
  if (now.looks[app].status === "signing" && look.status !== "ready") return;
  learn(mac, app, look);
}

/**
 * Looks at both, but for one that is being looked at already, or is known to be ready. `readyToo`: its
 * plan may be used up since.
 * ponytail: one that stops being ready says so with its next reply, which has it looked at again.
 */
export function checkBoth(mac: ThisMac, readyToo = false): void {
  const { asked, looks } = knownOf(mac);
  for (const app of APPS)
    if (!asked[app] && (readyToo || looks[app].status !== "ready")) void check(mac, app);
}

/** Goes on when Settings or the chat is left, and never starts a second. */
export async function signIn(mac: ThisMac, app: App): Promise<void> {
  const now = knownOf(mac);
  if (now.looks[app].status === "signing") return;
  learn(mac, app, { status: "signing" });
  const look = await mac.signIn(app).catch(() => undefined);
  now.asked[app] = undefined;
  // One that broke says nothing about the app, so look again.
  learn(mac, app, look ?? { status: "checking" });
  if (!look) await check(mac, app);
}

/**
 * The moment that a saved reply names, "24 Dec 2026, 18:00" by the clock of their time zone, or with
 * " UTC" (`clock` in agent/lib/mac-model.ts). This browser's zone stands in for one we don't know.
 */
export function momentOf(said: string, timeZone?: string): string | undefined {
  const [, clock, utc] = /^(\d.*?)( UTC)?$/.exec(said.replace(",", "")) ?? [];
  const shown = Date.parse(`${clock} UTC`);
  if (Number.isNaN(shown)) return undefined;
  try {
    /** How far their clock is ahead at that moment. */
    const ahead = (at: number) =>
      Date.parse(
        `${new Date(at).toLocaleString("en-US", { timeZone: utc ? "UTC" : timeZone, hourCycle: "h23" })} UTC`,
      ) - at;
    // Twice, as the clocks may change between the two.
    return new Date(shown - ahead(shown - ahead(shown))).toISOString();
  } catch {
    return undefined;
  }
}

/**
 * "Tue 18:00", or "29 Dec, 18:00" once a day's name could mean today, by the person's own clock
 * (`useLooks` draws it again when that is known). Null when it isn't a time.
 */
export function comesBack(until: string | undefined, now = Date.now()): string | null {
  const at = Date.parse(until ?? "");
  if (Number.isNaN(at)) return null;
  const timeZone = timeZoneNow();
  const { time, when } = datesIn(timeZone, now);
  // Six days, less the hour that is not there when summer time starts on one of them.
  if (at - now >= (6 * 24 - 1) * 3_600_000) return when(at);
  return `${new Date(at).toLocaleDateString("en-GB", { weekday: "short", timeZone })} ${time(at)}`;
}

/** Until when it is used up, in as few words: "15:10" today, else as `comesBack`. */
export function usedUntil(until: string | undefined, now = Date.now()): string | null {
  const again = startsAgain(until, now);
  return again?.startsWith("at ") ? again.slice(3) : comesBack(until, now);
}

/**
 * When it starts again, in words that go on from there: "at 15:10", "on Monday at 09:00", or "on 5 Jan at
 * 09:00" where a day's name could mean today. `short` for the day alone. Null when it isn't a time.
 */
export function startsAgain(
  until: string | undefined,
  now = Date.now(),
  short = false,
): string | null {
  const at = Date.parse(until ?? "");
  if (Number.isNaN(at)) return null;
  const timeZone = timeZoneNow();
  const { time, day } = datesIn(timeZone, now);
  if (day(at) === day(now)) return `at ${time(at)}`;
  // As in `comesBack`.
  const isSoon = at - now < (6 * 24 - 1) * 3_600_000;
  const name = new Date(at).toLocaleDateString("en-GB", { weekday: "long", timeZone });
  return `on ${isSoon ? name : day(at)}${short ? "" : ` at ${time(at)}`}`;
}
