// Which tools an agent has, by who answers: what the hub hands the person's own Claude or Codex
// (mac-model.ts), and what the web app's Tools lists (`GET tools`, hub-routes.ts).
import { SANDBOX_TOOLS } from "#lib/events.ts";
import type { Seat } from "#lib/mac-link.ts";
import { memoryFromEnv } from "#lib/memory.ts";
import { schedulerFromEnv } from "#lib/scheduler.ts";
import { vmFromEnv } from "#lib/vm.ts";
import { searchRegion } from "#lib/web-search.ts";

/** How eve runs a tool that is not in the model's list, such as every one of a connected app's. */
export const BY_NAME = "eve__tool";
/** The hub's own that are in no list either, as they are rarely needed (`deferred` in agent/tools). */
export const DEFERRED: ReadonlySet<string> = new Set([
  ...["manage_agents", "ask_agent", "schedules"],
]);
/** The browsers, the Mac's and the cloud computer's, and that one's screen. */
export const BROWSER: ReadonlySet<string> = new Set([
  ...["browser_open", "browser_look", "browser_act", "computer"],
]);

/**
 * The hub's tools that the Mac's agent gets. Closed on purpose: its own app has the web, so a tool
 * the hub gains later stays out until it is added here.
 */
const FOR_MAC = new Set([
  ...[
    "eve__search",
    BY_NAME,
    "connect_app",
    "change_profile",
    "document",
    "morning_brief",
    "skill",
    "team",
  ],
  ...BROWSER,
  ...["person__remember", "person__forget", "person__list"],
  // Another agent of theirs is given work by `jobs` there: `ask_agent` would hold the chat up until it is done.
  "jobs",
  ...[...DEFERRED].filter((tool) => tool !== "ask_agent"),
]);
/** And these where it works on the cloud computer: its app then leaves out its own shell and files. */
const FOR_CLOUD_WORK: ReadonlySet<string> = new Set(SANDBOX_TOOLS);
/** And only these for an hourly look at their apps, which may use no other (`preparesOnly`, permission.ts). */
const FOR_A_LOOK: ReadonlySet<string> = new Set(["eve__search", BY_NAME, "document", "team"]);

/** Where the Mac's agent works, and with what. */
type AtMac = {
  /** On the cloud computer. */
  cloud: boolean;
  /** At a Mac whose app has a Browser. */
  browses: boolean;
  /** In a job that was begun without the browser. */
  noBrowser?: boolean;
  /** In an hourly look at their apps (`onlyPrepares`, permission.ts), where it has none of its app's own either. */
  prepares?: boolean;
};
/** Whether the Mac's agent gets this tool of the hub's. */
export const macGets = (tool: string, seat: AtMac) =>
  (!seat.prepares || FOR_A_LOOK.has(tool)) &&
  (FOR_MAC.has(tool) || (seat.cloud && FOR_CLOUD_WORK.has(tool))) &&
  !(seat.noBrowser && BROWSER.has(tool)) &&
  // An older app would pass on the words about a picture without the picture.
  (tool !== "computer" || seat.browses);

/** What each app does of itself, by our names: desktop/src/local/claude.ts and codex.ts. */
const OWN: Record<Seat, readonly string[]> = {
  claude: ["web_search", "read_page"],
  // From an index: it opens no page.
  codex: ["web_search"],
};

const always = () => true;
const hasVm = () => vmFromEnv() !== null;
/** Every tool in agent/tools and the memory's, and whether this hub has the settings it reads. */
const SET_UP: Record<string, (browses: boolean) => boolean> = {
  web_search: () => Boolean(searchRegion()),
  read_page: always,
  // In the Mac app's own Browser, or else on the cloud computer (browser.ts).
  browser_open: (browses) => browses || hasVm(),
  browser_look: (browses) => browses || hasVm(),
  browser_act: (browses) => browses || hasVm(),
  computer: hasVm,
  bash: hasVm,
  read_file: hasVm,
  write_file: hasVm,
  edit_file: hasVm,
  share_file: hasVm,
  ask_question: always,
  change_profile: always,
  document: always,
  skill: always,
  team: always,
  manage_agents: always,
  ask_agent: always,
  // For whoever answers on their own plan: our cloud's model gets none (agent/tools/jobs.ts).
  jobs: always,
  // The key alone, as composioFromEnv goes by: a wrong address costs a turn its apps, not the turn.
  connect_app: () => Boolean(process.env.COMPOSIO_API_KEY),
  morning_brief: () => schedulerFromEnv() !== null,
  schedules: () => schedulerFromEnv() !== null,
  person__remember: () => memoryFromEnv() !== null,
};

/** The tools that work here for whoever answers: `app`, or our cloud. */
export function toolsFor(who: AtMac & { app?: Seat }): string[] {
  const here = Object.keys(SET_UP).filter((tool) => SET_UP[tool]?.(who.browses));
  return who.app
    ? [...(who.prepares ? [] : OWN[who.app]), ...here.filter((tool) => macGets(tool, who))]
    : here.filter((tool) => tool !== "jobs");
}
