// A stand-in hub with the sample people, agents, chats and numbers of the drawings, as answers of the
// types that the web app reads. Every route it calls is here, and a write changes the world it is given.
import type { Agent } from "../src/data/agents.ts";
import type { InviteLookup, Me, Next } from "../src/data/auth.ts";
import type { NewestLine } from "../src/data/chats.ts";
import type { ConnectedApp } from "../src/data/connections.ts";
import type { Opened } from "../src/data/documents.ts";
import type { Frame } from "../src/data/frame.ts";
import type { DecidedItem, OpenItem } from "../src/data/inbox.ts";
import type { Job } from "../src/data/jobs.ts";
import type { MemoryItem } from "../src/data/memory.ts";
import type { AuditEvent, OrgInfo, OrgUsage, UsageMetrics } from "../src/data/org.ts";
import type { Timed, Times } from "../src/data/schedules.ts";
import type { FoundWords } from "../src/data/search.ts";
import type { Profile } from "../src/data/settings.ts";
import type { OpenShared, SharedChat, Standing } from "../src/data/shared.ts";
import type { Skills } from "../src/data/skills.ts";
import type { TeamInvitation, TeamMember } from "../src/data/team.ts";
import type {
  App,
  Check,
  Likes,
  MacPage,
  MacSkill,
  Model,
  PlanUse,
  Seat,
  Shortcut,
  Work,
} from "../src/data/this-mac.ts";
import type { Today } from "../src/data/today.ts";
import type { MyUsage } from "../src/data/usage.ts";
import * as chats from "./chats.ts";
import { at, type Line } from "./events.ts";

/** Riya, whose app it is, and her team. */
export const RIYA = "p1";
export const ASHA = "p2";
export const DEV = "p3";
/** Her agents. The app gives each its mascot by its id (`charactersOf`, src/agents.tsx). */
export const ATLAS = "a1";
export const MILA = "a5";
export const JUNO = "a6";
export const NILO = "a9";
/** The chat that is always there. */
export const MAIN = "main";

export type Chat = {
  id: string;
  title: string;
  agent: string;
  lastActive: string;
  main?: true;
  /** eve's sessions of the main chat before this one. */
  earlier?: readonly string[];
  /** The chat that asked for it: then it is a job's own, and on no list. */
  askedIn?: string;
  /** What eve has of it; none for one that nobody wrote in. */
  lines?: readonly Line[];
  jobs?: readonly Job[];
  /** When the person asked for the job that it is. */
  since?: string;
  /** What the list says under it: what was said last. */
  line?: NewestLine;
  /** What comes of the next message in it, in place of a word: all of its lines by then, and its jobs. */
  next?: { lines: readonly Line[]; jobs: readonly Job[] };
};

/** What the Mac app says, and what this person picked in it. */
export type Mac = {
  version: string;
  checks: Record<App, Check>;
  models: Partial<Record<App, readonly Model[]>>;
  usage: Partial<Record<App, PlanUse>>;
  workspace: string;
  shortcut: Shortcut;
  opensAtLogin: boolean;
  /** The page in the app's own Browser. */
  page: MacPage | null;
  /** The person's own, which an older app says nothing of. */
  skills?: readonly MacSkill[];
};

export type World = {
  /** The moment that is drawn, as ISO. The page's clock stands at it. */
  now: string;
  /** Null for somebody who is not signed in. */
  me: Me | null;
  profile: Profile & { title: string };
  agents: Agent[];
  /** The newest first. */
  chats: Chat[];
  working: NonNullable<Frame["working"]>;
  unseen: NonNullable<Frame["unseen"]>;
  open: OpenItem[];
  decided: DecidedItem[];
  today: Omit<Today, "waiting" | "timeZone">;
  memories: MemoryItem[];
  apps: ConnectedApp[];
  documents: Opened[];
  members: TeamMember[];
  invitations: TeamInvitation[];
  org: OrgInfo;
  audit: AuditEvent[];
  orgUsage: OrgUsage;
  usage: MyUsage;
  times: Times;
  found: FoundWords[];
  shared: { list: SharedChat[]; open: Record<string, OpenShared>; standing: Standing };
  tools: string[];
  /** None in the drawings, which are from before them: Settings has no such page then. */
  skills?: Skills;
  computer: { on: boolean; control: "agent" | "person" };
  mac: Mac;
  /** Who answers, as this browser keeps it. */
  seat: { seat: Seat; work: Work; likes?: Likes };
  /** More that this browser keeps, by its key. */
  storage: Record<string, unknown>;
  /** What the sign-in routes answer. */
  auth: {
    /** What a code leads to; `wrong` refuses it, and they were `removed` from the team. */
    next: Next | "wrong" | "removed";
    /** The address may not sign up. */
    closed?: true;
    invite?: InviteLookup;
  };
};

/** India's own time of a day before, as "29 December, 11:05". */
const on = (day: string, time: string) => at(time, `2026-12-${day}`);

const agents: Agent[] = [
  {
    id: ATLAS,
    name: "Atlas",
    kind: "main",
    made: "2026-11-12T05:00:00.000Z",
    job: "Mail and plans",
    instructions: "Short answers. Ask before you send anything.",
    permission: "ask",
    state: "idle",
  },
  {
    id: MILA,
    name: "Mila",
    kind: "specialist",
    made: "2026-11-19T05:00:00.000Z",
    job: "Invoices",
    instructions: "Friendly, never pushy. Use my usual tone.",
    permission: "ask",
    state: "idle",
  },
  {
    id: JUNO,
    name: "Juno",
    kind: "specialist",
    made: on("02", "10:30"),
    job: "Receipts",
    instructions: "Sort by client, then by month.",
    permission: "ask",
    state: "idle",
  },
  {
    id: NILO,
    name: "Nilo",
    kind: "specialist",
    made: on("09", "10:30"),
    job: "Travel",
    instructions: "",
    permission: "ask",
    state: "paused",
  },
];

/** What waits for Riya: Mila's mail, and Atlas's two trains. */
export const LETTER: OpenItem = {
  id: "i1",
  kind: "approval",
  title: "Send the reminder to Kiran Stores?",
  prompt: chats.LETTER_ASKS,
  tool: "gmail__GMAIL_SEND_EMAIL",
  options: [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ],
  freeform: false,
  since: at("10:38"),
  conversationId: "reminder",
  agent: MILA,
};
export const TRAIN: OpenItem = {
  id: "i2",
  kind: "question",
  title: "Book the 08:10 to Mumbai?",
  prompt: chats.WHICH_TRAIN,
  tool: "ask_question",
  options: chats.TRAINS.map((one) => ({ id: one.label, ...one })),
  freeform: true,
  since: at("10:20"),
  conversationId: "train",
  agent: ATLAS,
};

// ---- The jobs of the main chat

const job = (id: string, title: string, agent: string, more: Partial<Job> = {}): Job => ({
  id,
  title,
  agent,
  state: "working",
  session: `s-${id}`,
  askedSession: `s-${MAIN}`,
  askedTurn: "turn_0",
  since: at("10:31"),
  documents: [],
  ...more,
});
export const HOTELS = job("hotels", "Three hotels in Lisbon", ATLAS);
export const KIRAN = job("kiran", "Remind Kiran Stores", MILA, { since: at("10:40") });
export const OCTOBER = job("october", "October for the accountant", JUNO, { since: at("10:40") });
export const FLIGHTS = job("flights", "Flights to Lisbon", ATLAS, {
  state: "in_line",
  session: null,
  since: at("10:40"),
});
export const OFFICE = job("office", "Day office for six", ATLAS, { since: at("09:12") });

/** A job's own chat, with what it did. */
export const jobChat = ({ id, title, agent, since }: Job, lines: readonly Line[]): Chat => ({
  id,
  title,
  agent,
  since,
  lastActive: at("10:41"),
  askedIn: MAIN,
  lines,
});
export const mainChat = (lines: readonly Line[], ...jobs: Job[]): Chat => ({
  id: MAIN,
  title: "Compare three hotels in Lisbon for the March trip.",
  agent: ATLAS,
  lastActive: at("10:36"),
  main: true,
  lines,
  // The hub gives the newest first.
  jobs: jobs.toReversed(),
});
const listed = (
  id: string,
  title: string,
  agent: string,
  lastActive: string,
  says: string,
  lines: readonly Line[],
): Chat => ({ id, title, agent, lastActive, line: { who: "agent", text: says }, lines });
const others: Chat[] = [
  listed("reminder", "Invoice reminder", MILA, at("09:00"), "To Kiran Stores", chats.mila),
  listed("receipts", "October receipts", JUNO, at("08:51"), "Sorted 37", chats.receipts),
  listed("train", "Train to Mumbai", ATLAS, at("08:20"), "Friday, two to choose from", chats.train),
  listed("notes", "Notes for the review", ATLAS, on("28", "14:20"), "One page, ready", chats.notes),
  listed(
    "gift",
    "A gift for Meera",
    ATLAS,
    on("24", "18:02"),
    "Ordered, it came on time",
    chats.gift,
  ),
  listed(
    ...(["keyboard", "A quieter keyboard", ATLAS, on("18", "11:30")] as const),
    ...(["Four compared, you kept yours", chats.keyboard] as const),
  ),
];
const jobChats: Chat[] = [
  jobChat(HOTELS, chats.hotelsPrices),
  jobChat(KIRAN, chats.kiranJob),
  jobChat(OCTOBER, chats.octoberJob),
  jobChat(OFFICE, chats.officeJob),
];
/** The main chat as given, and every other. */
export const withMain = (main: Chat, ...jobs: Chat[]): Chat[] => [
  main,
  ...others,
  ...jobs,
  ...jobChats.filter(({ id }) => !jobs.some((one) => one.id === id)),
];

// ---- Who works, as the left side says it

export const COMPARES = { agent: ATLAS, conversationId: "hotels", askedIn: MAIN };
export const PACKS = {
  agent: JUNO,
  conversationId: "receipts",
  progress: { done: 31, of: 37 },
  computer: true as const,
};
const works = {
  hotels: { ...COMPARES, title: "Comparing hotels" },
  packing: { ...PACKS, title: "Packing October" },
  sorting: { ...PACKS, title: "Sorting receipts" },
  writing: {
    agent: MILA,
    conversationId: "kiran",
    askedIn: MAIN,
    title: "Writing to Kiran Stores",
  },
};
export const WORKS = works;

// ---- Settings

const metrics = (turns: number): UsageMetrics => ({
  turns,
  inputTokens: turns * 5200,
  outputTokens: turns * 610,
  cachedTokens: turns * 3100,
  cacheWriteTokens: 0,
});
const member = (
  id: string,
  displayName: string,
  title: string,
  role: TeamMember["role"],
  timeZone: string,
  joined: string,
  awayUntil = "",
): TeamMember => ({
  id,
  displayName,
  title,
  email: `${displayName.toLowerCase()}@example.com`,
  role,
  timeZone,
  awayUntil,
  status: "active",
  joinedAt: joined,
  removedAt: null,
});
const event = (
  time: string,
  personId: string | null,
  type: string,
  data: Record<string, unknown> = {},
): AuditEvent => ({
  id: `e-${time}`,
  occurredAt: time,
  personId,
  agentId: null,
  turnId: null,
  type,
  data,
});
const timed = (
  id: string,
  kind: Timed["kind"],
  text: string,
  days: string,
  time: string,
  next: string,
  more: Partial<Timed> = {},
): Timed => ({
  id,
  kind,
  text,
  agent: ATLAS,
  conversationId: null,
  days,
  time,
  next,
  on: true,
  ...more,
});
const january = (day: number, time: string) => at(time, `2027-01-${`${day}`.padStart(2, "0")}`);
const app = (
  id: ConnectedApp["app"],
  name: string,
  description: string,
  state: ConnectedApp["state"],
): ConnectedApp => ({ app: id, name, description, state });

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const REMEMBERED = [
  "Prefers trains to flights under five hours",
  "Asha leads design and wants files a day early",
  "Invoices go out on the 22nd",
  "Vegetarian, no mushrooms",
  "The office is in Koregaon Park",
  "Keep mails short, and never start with “I hope this finds you well”",
  "The accountant wants receipts sorted by client, then by month",
  "Mondays before eleven stay free",
];

/** The document of the hotels job, which has the drawn words. */
const HOTELS_TEXT = `**Hotel Alma is the best of the three.** It is quiet, ten minutes on foot from the office, and the cheapest once breakfast is counted in.

| Hotel | A night | To the office | Noise |
| --- | --- | --- | --- |
| **Alma** | €140 to €165 | 10 min on foot | Quiet |
| **Rio** | €165 to €190 | 20 min by tram | A bar below |
| **Baixa House** | €128 to €172 | 15 min on foot | Quiet |

## What I did not find out

Whether Rio has a desk in the room. Baixa House is full on the 13th, so you would have to move for one night.
`;

const LAUNCH: OpenShared = {
  chat: { id: "launch", title: "Launch plan", startedBy: ASHA, last: 4, agent: null },
  people: [
    { id: RIYA, name: "Riya", here: true },
    { id: ASHA, name: "Asha", here: true },
    { id: DEV, name: "Dev", here: true },
  ],
  messages: (
    [
      [ASHA, "Asha", "12:47", "I put the launch plan in the folder. Can everyone look today?"],
      [DEV, "Dev", "12:57", "Looks good. I need the price page by Thursday."],
      [ASHA, "Asha", "13:07", "The price page is on Asha’s list for Wednesday."],
      [ASHA, "Asha", "13:17", "Which steps are done so far?"],
    ] as const
  ).map(([person, name, time, text], i) => ({
    n: i + 1,
    person,
    name,
    byAgent: i === 2,
    asks: i === 3 ? { id: RIYA, name: "Riya" } : null,
    text,
    key: null,
    at: at(time),
  })),
};

const base: World = {
  now: at("10:50"),
  me: {
    person: RIYA,
    email: "riya@example.com",
    organization: { id: "o1", name: "Sample Studio" },
    role: "owner",
  },
  profile: {
    name: "Riya",
    title: "Founder",
    timeZone: "Asia/Kolkata",
    workStart: "10:00",
    workEnd: "19:00",
    quietStart: "22:00",
    quietEnd: "08:00",
    awayUntil: "",
  },
  agents,
  chats: withMain(mainChat(chats.talk, HOTELS)),
  working: [works.hotels, works.packing],
  unseen: [],
  open: [LETTER, TRAIN],
  decided: [
    {
      ...{ id: "d1", title: "Deskhouse for Tuesday", tool: null, choice: "Hold it" },
      ...{ at: at("09:50"), conversationId: MAIN, agent: ATLAS },
    },
    {
      id: "d2",
      title: "The notes to Asha",
      tool: "gmail__GMAIL_SEND_EMAIL",
      choice: "Send",
      at: at("05:50"),
      conversationId: "notes",
      agent: ATLAS,
    },
  ],
  today: {
    brief: {
      conversationId: MAIN,
      items: ["Two things need you, and the design review is at 11:30."],
    },
    failed: null,
    schedule: { time: "08:00", days: [1, 2, 3, 4, 5], focus: "Mail from clients" },
    calendar: {
      next: { title: "Design review", at: at("11:30"), until: at("12:30") },
      free: { at: at("14:00"), until: at("16:00") },
    },
    finished: [
      {
        id: "reminder",
        title: "Late invoices listed",
        summary: "Two are past due",
        at: on("30", "23:40"),
      },
    ],
  },
  memories: REMEMBERED.map((content, i) => ({
    id: `m${i + 1}`,
    content,
    createdAt: on(`${30 - i}`, "12:00"),
  })),
  apps: [
    app("gmail", "Gmail", "Read and send your mail", "connected"),
    app("googlecalendar", "Google Calendar", "See and plan your time", "connected"),
    app("slack", "Slack", "Read and write messages", "needs_reconnect"),
    app("notion", "Notion", "Find and write pages", "not_connected"),
    app("linear", "Linear", "Follow and change issues", "not_connected"),
  ],
  documents: [
    {
      id: "d1",
      title: "Three hotels in Lisbon",
      version: 2,
      updated: at("10:52"),
      body: HOTELS_TEXT,
      versions: [
        { n: 2, at: at("10:52") },
        { n: 1, at: at("10:44") },
      ],
    },
  ],
  members: [
    member(RIYA, "Riya", "Founder", "owner", "Asia/Kolkata", "2026-09-02T05:00:00.000Z"),
    member(ASHA, "Asha", "Design", "admin", "Asia/Kolkata", "2026-09-14T05:00:00.000Z"),
    // The Monday after the drawn day.
    member(
      ...([DEV, "Dev", "Sales", "member", "Europe/London"] as const),
      ...(["2026-10-05T05:00:00.000Z", "2027-01-04"] as const),
    ),
    {
      ...member("p4", "Noor", "Design", "member", "Asia/Kolkata", "2026-10-12T05:00:00.000Z"),
      status: "removed",
      removedAt: on("02", "10:00"),
    },
  ],
  invitations: [
    {
      id: "v1",
      email: "sam@example.com",
      role: "member",
      invitedBy: RIYA,
      createdAt: on("29", "10:55"),
      expiresAt: at("10:55", "2027-01-05"),
    },
  ],
  org: {
    id: "o1",
    name: "Sample Studio",
    createdAt: "2026-09-02T05:00:00.000Z",
    updatedAt: on("29", "12:10"),
    activeMembers: 3,
    removedMembers: 1,
    pendingInvitations: 1,
  },
  audit: [
    event(at("11:02"), RIYA, "member.role_changed", { target: DEV, from: "admin", to: "member" }),
    event(at("10:47"), RIYA, "approval.decided", {
      decision: "approved",
      tool: "gmail__GMAIL_SEND_EMAIL",
    }),
    event(at("10:40"), RIYA, "invitation.created", { role: "member" }),
    event(at("09:12"), RIYA, "connection.connected", { app: "googlecalendar" }),
    event(at("08:02"), null, "brief.sent"),
    event(on("30", "17:25"), ASHA, "agent.created", { kind: "specialist" }),
    event(on("30", "16:10"), DEV, "shared_chat.started"),
    event(on("30", "09:41"), RIYA, "computer.turned", { on: false }),
    event(on("29", "12:10"), RIYA, "org.changed", { fields: ["name"] }),
    event(on("29", "11:05"), ASHA, "memory.saved"),
    // Behind "Load older".
    event(on("28", "15:30"), RIYA, "agent.changed", { fields: ["job"] }),
    event(on("28", "10:12"), DEV, "conversation.started"),
  ],
  orgUsage: {
    from: on("01", "00:00"),
    to: at("10:50"),
    totals: metrics(214),
    byPerson: [RIYA, ASHA, DEV].map((personId, i) => ({
      personId,
      displayName: ["Riya", "Asha", "Dev"][i],
      ...metrics([120, 64, 30][i]),
    })),
    byModel: [
      { model: "claude-opus-5-6", ...metrics(150) },
      { model: "claude-haiku-5-5", ...metrics(64) },
    ],
    byDay: [22, 31, 40, 18, 35, 44, 24].map((turns, i) => ({
      day: `2026-12-${25 + i}`,
      ...metrics(turns),
    })),
  },
  usage: {
    cloudReplies: 12,
    agents: {
      [ATLAS]: [true, true, true, true, false, true, true],
      [MILA]: [true, true, false, false, true, true, false],
      [JUNO]: [true, false, true, true, false, true, false],
      [NILO]: [false, false, false, false, false, false, false],
    },
  },
  times: {
    clock: true,
    timeZone: "Asia/Kolkata",
    schedules: [
      timed("call", "reminder", "Call Priya about the lease", "Today", "17:00", at("17:00"), {
        at: "2026-12-31T17:00",
      }),
      timed(
        "prices",
        "reminder",
        "Send Dev the new price list",
        "Tomorrow",
        "09:00",
        january(1, "09:00"),
        {
          at: "2027-01-01T09:00",
        },
      ),
      timed(
        "plants",
        "reminder",
        "Water the plants",
        "Every Sunday",
        "10:00",
        january(3, "10:00"),
        {
          cron: "0 10 * * 0",
        },
      ),
      timed("brief", "brief", "Mail from clients", "Weekdays", "08:00", january(1, "08:00"), {
        cron: "0 8 * * 1-5",
      }),
      timed(
        "missing",
        "task",
        "Ask me for the receipts that are missing",
        "The 1st of each month",
        "09:30",
        january(1, "09:30"),
        {
          agent: JUNO,
          cron: "30 9 1 * *",
        },
      ),
      timed(
        "unpaid",
        "task",
        "Look for invoices that nobody paid",
        "Weekdays",
        "10:00",
        january(1, "10:00"),
        {
          agent: MILA,
          cron: "0 10 * * 1-5",
        },
      ),
      timed(
        "lisbon",
        "task",
        "Look up what the three hotels in Lisbon cost",
        "Every Monday",
        "09:00",
        january(4, "09:00"),
        {
          cron: "0 9 * * 1",
        },
      ),
    ],
  },
  found: [
    {
      conversationId: MAIN,
      title: "Main chat",
      agent: ATLAS,
      who: "agent",
      text: "Hotel Alma is the best of the three: quiet, €140 a night.",
      at: at("10:52"),
    },
    {
      conversationId: MAIN,
      title: "Main chat",
      agent: ATLAS,
      who: "you",
      text: "Remind Kiran Stores about the invoice, please.",
      at: at("10:41"),
    },
    {
      conversationId: MAIN,
      title: "Main chat",
      agent: ATLAS,
      who: "agent",
      text: "The invoice from 22 December is still open.",
      at: on("30", "16:20"),
    },
    {
      conversationId: MAIN,
      title: "Main chat",
      agent: ATLAS,
      who: "agent",
      text: "Taberna do Largo. You wrote that the fish was the best of the trip.",
      at: "2026-10-03T14:44:00.000Z",
    },
  ],
  shared: {
    list: [
      {
        ...{
          id: "launch",
          title: "Launch plan",
          lastActive: at("13:17"),
          agent: null,
          asked: true,
        },
        people: LAUNCH.people.map(({ id, name }) => ({ id, name })),
      },
    ],
    open: { launch: LAUNCH },
    standing: { state: "idle", heard: 0 },
  },
  tools: [
    ...["web_search", "read_page", "browser_open", "browser_act", "computer", "bash"],
    ...["read_file", "write_file", "edit_file", "share_file", "ask_question", "change_profile"],
    ...["morning_brief", "schedules", "jobs", "document", "person__remember"],
  ],
  computer: { on: true, control: "agent" },
  mac: {
    version: "0.7.0",
    checks: {
      claude: { status: "ready", plan: "Max" },
      codex: { status: "not_installed" },
    },
    models: {
      claude: [
        { id: "claude-opus-5-6", name: "Opus 5.6", efforts: EFFORTS },
        { id: "claude-sonnet-5-6", name: "Sonnet 5.6", efforts: EFFORTS },
        { id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: [] },
        { id: "claude-fable-5-2", name: "Fable 5.2", efforts: EFFORTS },
      ],
    },
    usage: {
      claude: {
        session: { used: 38, until: at("15:10") },
        week: { used: 61, until: january(4, "09:00") },
        models: [{ name: "Fable", used: 24, until: january(4, "09:00") }],
        at: at("10:49"),
      },
    },
    workspace: "~/Oryxa/Workspace",
    shortcut: {
      value: "Alt+Shift+Space",
      taken: false,
      choices: [
        { value: "Alt+Shift+Space", name: "⌥⇧Space" },
        { value: "Control+Alt+Space", name: "⌃⌥Space" },
        { value: "", name: "Off" },
      ],
    },
    opensAtLogin: true,
    page: null,
  },
  seat: { seat: "claude", work: "mac", likes: { claude: { effort: "high" } } },
  storage: {
    "oryxa.notifications": { person: RIYA, kinds: ["needs-yes", "brief"] },
  },
  auth: { next: { next: "done" } },
};

/** The sample world, with what a screen has otherwise. Each call gives one of its own to change. */
export const world = (over: Partial<World> = {}): World => structuredClone({ ...base, ...over });
/** The world as it is on an ordinary morning, to make overrides from. */
export const usual: Readonly<World> = base;

// ---- The answers

export type Answer = { status: number; body: unknown };
const ok = (body: unknown = { ok: true }): Answer => ({ status: 200, body });
const no = (status: number, code: string): Answer => ({
  status,
  body: { ok: false, code, error: code },
});

const nowIn = (w: World) => new Date(w.now).toISOString();
const oneChat = ({ id, title, agent, lastActive, line, lines, ...more }: Chat) => ({
  id,
  title,
  agent,
  lastActive,
  line,
  session: lines?.length ? `s-${id}` : null,
  ...(more.main && { main: more.main, earlier: more.earlier ?? [] }),
  ...(more.askedIn && { askedIn: more.askedIn, job: { title, since: more.since } }),
});

/** The name of the agent whose chat it is. */
const agentOf = (w: World, id: string | null) => {
  const chat = w.chats.find((one) => one.id === id);
  return w.agents.find((one) => one.id === (chat?.agent ?? ATLAS))?.name ?? "Atlas";
};

/** The drawings count the train in the Inbox, and yet their left side does not say that Atlas asks. */
const isTold = ({ conversationId }: OpenItem) => conversationId !== TRAIN.conversationId;

function frameOf(w: World): Frame {
  return {
    displayName: w.profile.name || null,
    inboxCount: w.open.length,
    waiting: w.open.filter(isTold).map(({ id, kind, conversationId, job }) => ({
      id,
      kind,
      agent: agentOf(w, conversationId),
      conversationId,
      ...(job && { askedIn: job.askedIn }),
    })),
    working: w.working,
    unseen: w.unseen,
    brief: w.today.brief?.conversationId ?? null,
    shared: true,
    filesToMac: true,
  };
}

const stateOf = ({ working }: World, { id, state }: Agent): Agent["state"] => {
  if (state === "paused") return state;
  return working.some(({ agent }) => agent === id) ? "working" : "idle";
};

/** What one's own chats say that have these words in them. */
const foundIn = (w: World, q: string) =>
  w.found.filter(({ text }) => text.toLowerCase().includes(q.trim().toLowerCase()));

/** Marks a question as answered. */
function settle(w: World, id: string, choice: string): Answer {
  const item = w.open.find((one) => one.id === id);
  if (!item) return ok({ status: "already" });
  w.open = w.open.filter((one) => one !== item);
  w.decided = [
    {
      ...{ id, title: item.title || item.prompt.split("\n")[0], tool: item.tool, choice },
      ...{ at: nowIn(w), conversationId: item.conversationId, agent: item.agent },
    },
    ...w.decided,
  ];
  return ok({ status: "ok" });
}

type Body = Record<string, unknown>;
const text = (body: Body, key: string) => (typeof body[key] === "string" ? body[key] : "");
/** Takes over what a PATCH or PUT gives. */
const put = <T extends object>(one: T, body: Body): T => Object.assign(one, body);

/** The hub's sign-in routes. */
function signIn(w: World, method: string, path: string, body: Body): Answer {
  const { auth } = w;
  switch (`${method} ${path}`) {
    case "GET me":
      return w.me ? ok({ ok: true, ...w.me }) : no(401, "sign_in_required");
    case "POST refresh":
      return w.me ? ok() : no(401, "sign_in_required");
    case "POST code/start":
      return auth.closed ? no(403, "sign_up_closed") : ok();
    case "POST code/verify":
      if (auth.next === "wrong") return no(400, "invalid_code");
      if (auth.next === "removed") return no(403, "person_removed");
      if (auth.next.next === "done") w.me = { ...(usual.me as Me) };
      return ok({ ok: true, ...auth.next });
    case "POST invite/lookup":
      return auth.invite ? ok(auth.invite) : no(404, "invitation_invalid");
    case "POST invite/accept":
    case "POST team":
    case "POST organization":
      w.me = { ...(usual.me as Me) };
      if (path === "team") w.me.organization = { id: "o1", name: text(body, "name") };
      return ok({ ok: true, next: "done" });
    case "POST sign-out":
      w.me = null;
      return ok();
  }
  return no(404, "not_found");
}

const startedIn = (lines: readonly Line[]) =>
  lines.flatMap((line) => line.facts.filter(({ type }) => type === "turn.started"));

/** One message to the main chat or another, which the agent answers at once. */
function hear(w: World, session: string, words: string): Answer {
  const chat = w.chats.find(({ id }) => `s-${id}` === session);
  if (!chat) return no(404, "session_not_found");
  const lines = chat.lines ?? [];
  const n = startedIn(lines);
  const now = nowIn(w);
  chat.lines = chat.next?.lines ?? [...lines, ...chats.answerTo(words, n.length, now)];
  chat.jobs = chat.next?.jobs ?? chat.jobs;
  chat.next = undefined;
  chat.lastActive = now;
  return ok({ ok: true, sessionId: session, deliveryId: `d${n.length}` });
}

const wordsIn = (message: unknown): string =>
  typeof message === "string"
    ? message
    : Array.isArray(message)
      ? message.map((part) => text(part as Body, "text")).join("")
      : "";

/** The lines of a session, as its stream has them. */
export const linesOf = (w: World, session: string): readonly Line[] =>
  w.chats.find(({ id }) => `s-${id}` === session)?.lines ?? [];

/**
 * What the hub answers to one call. `path` is what follows /eve/v1/, with its query. `body` is the call's,
 * parsed. A session's stream is not here: shoot.ts keeps it open (`linesOf`).
 */
export function answer(w: World, method: string, path: string, given?: unknown): Answer {
  const url = new URL(path, "http://hub");
  const body = (given ?? {}) as Body;
  const [area, ...parts] = url.pathname.slice(1).split("/").map(decodeURIComponent);
  if (area === "health") return ok();
  if (area === "auth") return signIn(w, method, parts.join("/"), body);
  if (area === "session") {
    const [id] = parts;
    if (parts[1] === "cancel") {
      w.working = w.working.filter(({ conversationId }) => `s-${conversationId}` !== id);
      return ok({ deliveryId: "stop" });
    }
    if (id) return hear(w, id, wordsIn(body.message));
    // A new chat: its row is made by the PUT before it, and gets its session here.
    const chat = w.chats.find(({ lines }) => !lines?.length);
    if (!chat) return no(404, "conversation_not_found");
    chat.lines = [];
    return hear(w, `s-${chat.id}`, wordsIn(body.message));
  }
  if (area !== "hub") return no(404, "not_found");
  if (!w.me) return no(401, "sign_in_required");
  return hubAnswer(w, method, parts, url.searchParams, body);
}

function hubAnswer(
  w: World,
  method: string,
  [what = "", id = "", more = "", last = ""]: string[],
  query: URLSearchParams,
  body: Body,
): Answer {
  const isRead = method === "GET";
  const now = nowIn(w);
  switch (what) {
    case "frame":
      return ok(frameOf(w));
    case "profile":
      if (!isRead) put(w.profile, body);
      return ok({ profile: w.profile });
    case "today":
      return ok({ ...w.today, waiting: w.open, timeZone: w.profile.timeZone });
    case "brief":
      w.today.schedule = body.time ? { time: text(body, "time"), days: null } : null;
      return ok();
    case "inbox":
      if (isRead) return ok({ open: w.open, decided: w.decided });
      return settle(w, id, text(body, "optionId") || text(body, "text") || "Yes");
    case "agents": {
      const one = w.agents.find((agent) => agent.id === id);
      if (isRead)
        return ok({
          agents: w.agents.map((agent) => ({ look: null, ...agent, state: stateOf(w, agent) })),
        });
      if (method === "POST") {
        const agent: Agent = {
          // The next mascot, as the drawing gives it.
          id: "a7",
          name: text(body, "name"),
          kind: "specialist",
          job: text(body, "job"),
          instructions: text(body, "instructions"),
          permission: body.permission === "do_anything" ? "do_anything" : "ask",
          state: "idle",
          made: now,
        };
        w.agents.push(agent);
        return ok({ agent });
      }
      if (!one) return no(404, "agent_not_found");
      if (method === "DELETE") w.agents = w.agents.filter((agent) => agent !== one);
      return ok({ agent: put(one, method === "PATCH" ? body : {}) });
    }
    case "main": {
      const main = w.chats.find((chat) => chat.main);
      return main ? ok({ conversation: oneChat(main) }) : no(404, "not_found");
    }
    case "conversations":
      return conversations(w, method, id, more, body);
    case "jobs": {
      const chat = w.chats.find(({ jobs }) => jobs?.some((job) => job.id === body.id));
      if (chat)
        chat.jobs = chat.jobs?.map((job) =>
          job.id === body.id ? { ...job, state: "stopped" as const, ended: now } : job,
        );
      w.working = w.working.filter(({ conversationId }) => conversationId !== body.id);
      return ok({ stopped: [body.id] });
    }
    case "documents": {
      if (!id)
        return ok({ documents: w.documents.map(({ body: _, versions: __, ...one }) => one) });
      const document = w.documents.find((one) => one.id === id);
      return document ? ok({ document }) : no(404, "document_not_found");
    }
    case "connections": {
      const one = w.apps.find((app) => app.app === id);
      if (isRead) return ok({ apps: w.apps });
      if (id === "complete") return ok({ app: "slack" });
      if (!one) return no(404, "connection_not_found");
      if (method === "DELETE") one.state = "not_connected";
      return ok(method === "PUT" ? { url: `https://connect.example/${id}` } : undefined);
    }
    case "memories":
      return memories(w, method, id, body);
    case "schedules":
      return schedules(w, method, id, body);
    case "usage":
      return ok(w.usage);
    case "search":
      return ok({ found: foundIn(w, query.get("q") ?? "") });
    case "tools":
      return ok({ tools: w.tools });
    case "skills":
      if (!w.skills) return no(404, "not_found");
      if (id === "release-notes") return no(503, "unavailable");
      return ok(w.skills);
    case "browser":
      if (!isRead) {
        w.computer.control = body.control === "person" ? "person" : "agent";
        return ok();
      }
      if (!w.computer.on) return no(404, "browser_not_found");
      return ok({
        url: "wss://live.example/live/vm1",
        protocol: "oryxa-live.sample",
        control: w.computer.control,
      });
    case "computer":
      w.computer.on = body.on === true;
      return ok();
    case "team":
      return team(w, method, id, more, last, query, body);
    case "org":
      return org(w, method, id, query, body);
    case "shared":
      return shared(w, method, id, more, last, query, body);
  }
  return no(404, "not_found");
}

function conversations(w: World, method: string, id: string, more: string, body: Body): Answer {
  const chat = w.chats.find((one) => one.id === id);
  if (!id) {
    const list = w.chats.filter(({ askedIn }) => !askedIn).map(oneChat);
    return ok({ conversations: list });
  }
  if (more === "seen") {
    w.unseen = w.unseen.filter(({ conversationId }) => conversationId !== id);
    return ok();
  }
  if (method === "PUT") {
    if (chat) chat.lastActive = nowIn(w);
    else {
      const agent = text(body, "agent") || ATLAS;
      w.chats.unshift({ id, title: text(body, "title"), agent, lastActive: nowIn(w) });
    }
    return ok();
  }
  if (!chat) return no(404, "conversation_not_found");
  if (more === "jobs") return ok({ jobs: chat.jobs ?? [] });
  if (method !== "GET") return ok();
  // The whole job, as the chat that asked for it has that.
  const job = w.chats.flatMap(({ jobs = [] }) => jobs).find((one) => one.id === id);
  return ok({ conversation: { ...oneChat(chat), ...(job && { job }) } });
}

function memories(w: World, method: string, id: string, body: Body): Answer {
  if (method === "GET") return ok({ memories: w.memories });
  const content = text(body, "content");
  if (method === "POST") {
    // Undo puts one back where its day has it.
    const old = usual.memories.find((one) => one.content === content);
    const memory = old ?? { id: `m-${content.length}`, content, createdAt: nowIn(w) };
    w.memories = [...w.memories, memory].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return ok({ ok: true, memory });
  }
  if (!id) {
    const deleted = w.memories.length;
    w.memories = [];
    return ok({ ok: true, deleted });
  }
  const memory = w.memories.find((one) => one.id === id);
  if (!memory) return no(404, "memory_not_found");
  if (method === "PATCH") return ok({ ok: true, memory: put(memory, { content }) });
  w.memories = w.memories.filter((one) => one !== memory);
  return ok();
}

function schedules(w: World, method: string, id: string, body: Body): Answer {
  const { times } = w;
  if (method === "GET") return ok(times);
  if (method === "POST") {
    const schedule: Timed = {
      id: `t${times.schedules.length}`,
      kind: body.kind === "task" ? "task" : "reminder",
      text: text(body, "text"),
      agent: text(body, "agent") || ATLAS,
      conversationId: null,
      ...(body.at ? { at: text(body, "at") } : { cron: text(body, "cron") }),
      days: body.at ? "Today" : "Every week",
      time: "17:00",
      next: text(body, "at") || at("17:00"),
      on: true,
    };
    times.schedules = [...times.schedules, schedule];
    return ok({ schedule });
  }
  const schedule = times.schedules.find((one) => one.id === id);
  if (!schedule) return no(404, "schedule_not_found");
  if (method === "DELETE") times.schedules = times.schedules.filter((one) => one !== schedule);
  else put(schedule, { ...body, ...(body.on === false && { next: null }) });
  return ok({ schedule });
}

function team(
  w: World,
  method: string,
  what: string,
  id: string,
  _more: string,
  query: URLSearchParams,
  body: Body,
): Answer {
  if (what === "members") {
    const status = query.get("status") ?? "active";
    const includeEmails = query.get("emails") !== "false";
    const one = w.members.find((member) => member.id === id);
    if (method === "GET")
      return ok({
        members: w.members
          .filter((member) => status === "all" || member.status === status)
          .map((member) => (includeEmails ? member : { ...member, email: null })),
      });
    if (!one) return no(404, "member_not_found");
    if (method === "PATCH") return ok({ ok: true, member: put(one, body) });
    if (method === "DELETE") put(one, { status: "removed", removedAt: nowIn(w) });
    if (method === "POST") put(one, { status: "active", removedAt: null });
    return ok({ ok: true, member: one, failed: [] });
  }
  if (method === "GET") return ok({ invitations: w.invitations });
  if (method === "DELETE") {
    w.invitations = w.invitations.filter((one) => one.id !== id);
    return ok();
  }
  const week = new Date(Date.parse(w.now) + 7 * 86_400_000).toISOString();
  const old = w.invitations.find((one) => one.id === id);
  const invitation: TeamInvitation = old
    ? put(old, { expiresAt: week })
    : {
        id: `v${w.invitations.length + 1}`,
        email: text(body, "email"),
        role: body.role === "admin" ? "admin" : "member",
        invitedBy: RIYA,
        createdAt: nowIn(w),
        expiresAt: week,
      };
  if (!old) w.invitations = [...w.invitations, invitation];
  return ok({ ok: true, invitation, emailed: true });
}

function org(w: World, method: string, what: string, query: URLSearchParams, body: Body): Answer {
  if (what === "usage") return ok(w.orgUsage);
  if (what === "audit") {
    const [type, person] = [query.get("type"), query.get("personId")];
    const all = w.audit.filter(
      (one) => (!type || one.type === type) && (!person || one.personId === person),
    );
    const from = query.get("before") ? 10 : 0;
    const events = all.slice(from, from + 10);
    return ok({ events, nextCursor: all.length > from + 10 ? "older" : null });
  }
  if (what === "transfer-ownership")
    return ok({ ok: true, owner: body.targetPersonId, selfRole: body.demoteSelfTo ?? "owner" });
  if (method === "PATCH") put(w.org, { name: text(body, "name") });
  return ok({ ok: true, organization: w.org });
}

function shared(
  w: World,
  method: string,
  id: string,
  what: string,
  who: string,
  query: URLSearchParams,
  body: Body,
): Answer {
  if (!id && method === "GET") return ok({ chats: w.shared.list });
  if (!id) {
    const [chat, agent] = [text(body, "id"), text(body, "conversation")];
    const title = text(body, "title") || "Shared chat";
    w.shared.open[chat] = {
      chat: { id: chat, title, startedBy: RIYA, last: 0, agent },
      people: [{ id: RIYA, name: w.profile.name, here: true }],
      messages: [],
    };
    const one = { id: chat, title, lastActive: nowIn(w), agent, asked: false };
    w.shared.list = [one, ...w.shared.list];
    return ok();
  }
  const open = w.shared.open[id];
  if (!open) return no(404, "shared_chat_not_found");
  if (!what) {
    const after = Number(query.get("after") ?? 0);
    return ok({ ...open, messages: open.messages.filter(({ n }) => n > after) });
  }
  if (what === "agent" && method === "GET") return ok({ agent: w.shared.standing });
  if (what === "agent") {
    const conversation = text(body, "conversation");
    open.chat.agent ??= conversation;
    return ok({ conversation: open.chat.agent });
  }
  if (what === "people" && method === "PUT") {
    const one = w.members.find((member) => member.id === who);
    if (!one) return no(404, "member_not_found");
    open.people = [...open.people, { id: one.id, name: one.displayName, here: false }];
    return ok();
  }
  if (what === "messages") {
    const n = open.chat.last + 1;
    const asks = w.members.find((one) => one.id === body.asks);
    open.messages = [
      ...open.messages,
      {
        n,
        person: RIYA,
        name: w.profile.name,
        byAgent: false,
        asks: asks ? { id: asks.id, name: asks.displayName } : null,
        text: text(body, "text"),
        key: text(body, "key"),
        at: nowIn(w),
      },
    ];
    open.chat.last = n;
    return ok({ n });
  }
  return ok();
}
