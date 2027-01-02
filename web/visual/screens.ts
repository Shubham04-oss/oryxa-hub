// The drawn screens: where each is in the app, what its world has otherwise, and the way to that state by
// the names that a person hears. An address or a name that the app does not have yet is as it should be.
import { readFileSync } from "node:fs";
import type { Locator, Page } from "playwright";
import type { Organization } from "../src/data/auth.ts";
import type { Job } from "../src/data/jobs.ts";
import * as chats from "./chats.ts";
import type { Size } from "./computer.ts";
import { at } from "./events.ts";
import { homeLost, homeOpen, type Proof } from "./proofs.ts";
import {
  ATLAS,
  COMPARES,
  FLIGHTS,
  HOTELS,
  JUNO,
  jobChat,
  KIRAN,
  LETTER,
  MAIN,
  type Mac,
  mainChat,
  OCTOBER,
  OFFICE,
  PACKS,
  RIYA,
  TRAIN,
  usual,
  WORKS,
  type World,
  withMain,
} from "./world.ts";

export type Look = "dark" | "light";
/** "dark", "light" or "both". */
export function looksIn(word: string): Look[] {
  if (word === "both") return ["dark", "light"];
  if (word === "dark" || word === "light") return [word];
  throw new Error(`--look is dark, light or both, not ${word}`);
}

export type Screen = {
  path: string;
  world?: Partial<World>;
  steps?: (page: Page) => Promise<unknown>;
  /** The window, where it is not 1280x820. */
  size?: [number, number];
  /** Where the window's three buttons are; none where no window is drawn. */
  buttons?: { x: number; y: number };
  /** The picture behind it: the empty window's frost if it is none of the others. */
  behind?: "sign" | "bar";
  /** Where its corner is in the drawing, which can show more than the window. */
  from?: { x: number; y: number };
  /** Which drawing that is, where it has another name than the screen. */
  drawn?: string;
  /** The size of the cloud computer's screen, where the drawing has one of another shape than it is by itself. */
  computer?: Size;
  /** What of the page `loftworks.svg` the small picture of it has: x, y, width and height, where it is not all. */
  page?: string;
  /** What a person does next, which only a real browser can say: it tells what went wrong. */
  proof?: Proof;
  /** What has to be built before the app can show it. */
  later?: string;
  /** A sheet that explains, and no screen of the app: why it is not drawn here. */
  board?: string;
};

// ---- Ways to a state

type Within = Pick<Page, "getByRole">;
const button = (page: Within, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const press =
  (name: string | RegExp, which: "first" | "last" | number = "first") =>
  (page: Page) => {
    const all = button(page, name);
    return (typeof which === "number" ? all.nth(which) : all[which]()).click();
  };
/** One step after the other. */
const then =
  (...steps: ((page: Page) => Promise<unknown>)[]) =>
  async (page: Page) => {
    for (const step of steps) await step(page);
  };
/** Opens one of the tools beside the chat, by its button on the right edge; the smallest window has them in its drawer. */
export const tool = (name: string) => async (page: Page) => {
  const strip = page.getByRole("toolbar", { name: "In this chat" });
  if (await strip.count()) return button(strip, name).click();
  await press("Everything else")(page);
  const short: Record<string, string> = {
    "Cloud computer": "Computer",
    "Reminders and routines": "Reminders",
  };
  await button(page.getByRole("dialog"), short[name] ?? name).click();
};
/** Gives the open tool the window, which it has already where there is no room beside it. */
export const fill = async (page: Page) => {
  const larger = button(page, "Fill the window");
  if (await larger.count()) await larger.click();
  // Off the button, which is lit while it is pointed at.
  await page.mouse.move(0, 0);
};
/** The first picture of the cloud computer has come: nothing on the page says when. */
const seesComputer = (page: Page) =>
  page.evaluate(async () => {
    const wait = () => new Promise((done) => setTimeout(done, 100));
    const comes = () => document.querySelector(".small-window, .computer, .live-screen");
    for (let tries = 0; tries < 20 && !comes(); tries++) await wait();
    // A narrow chat has no room for the small window, which then does not come by itself.
    if (!comes()) return;
    const isThere = () => {
      const screen = document.querySelector<HTMLCanvasElement>(
        ":is(.computer-picture, .live-screen) canvas",
      );
      return !!screen?.width && !!screen.getContext("2d")?.getImageData(9, 9, 1, 1).data[0];
    };
    for (let tries = 0; tries < 150 && !isThere(); tries++) await wait();
    if (!isThere()) throw new Error("the computer's picture did not come");
  });
const write = (name: string | RegExp, words: string) => (page: Page) =>
  page.getByRole("textbox", { name, exact: true }).first().fill(words);
/** Opens Search, whose field also has a list, and types there. */
const finds = (words: string) => async (page: Page) => {
  await page.keyboard.press("Meta+k");
  await page.getByRole("combobox", { name: "Search, or ask Atlas" }).fill(words);
};
/** The message box, which can say whom it writes to. */
const says = (words: string) => write(/^Message/, words);
/** Goes back to the first line of what was written, which the drawings show. */
const readsFromTop = async (page: Page) => {
  // The box goes to what was typed last once more, in the next picture.
  await page.waitForTimeout(100);
  await page.evaluate(() => document.querySelector("textarea")?.scrollTo(0, 0));
};
/** Opens a menu by its button and picks one of it. */
const choose = (menu: RegExp, name: RegExp) => async (page: Page) => {
  await button(page, menu).click();
  await page.locator("[role=menu], [role=listbox]").first().waitFor();
  const role = (kind: string): Locator => page.getByRole(kind, { name });
  for (const kind of ["menuitemradio", "menuitem", "option"])
    if (await role(kind).count()) return role(kind).first().click();
  throw new Error(`no ${name} in the menu ${menu}`);
};
/** Opens it, and points somewhere else: the drawings show nothing that is pointed at. */
const seat = then(press(/^Who answers/), (page) => page.mouse.move(0, 0));

type Picked = { readonly name: string; readonly type: string; readonly size: number };
const picture = (file: string) => readFileSync(new URL(file, import.meta.url));
/** A file of that size, and a picture that can be seen for one that is a picture. */
function given({ name, type, size }: Picked) {
  const buffer = Buffer.alloc(Math.round(size));
  if (type === "image/jpeg")
    picture(name.startsWith("Room") ? "room.jpg" : "layout.jpg").copy(buffer);
  return { name, mimeType: type, buffer };
}
const attach =
  (...files: Picked[]) =>
  (page: Page) =>
    page.locator('input[type="file"]').first().setInputFiles(files.map(given));

/** Three files are held over the window. What hangs on the pointer then, and the pointer, are the Mac's own. */
const dragsFiles = (page: Page) =>
  page.evaluate(() => {
    const files = new DataTransfer();
    for (const name of ["Floor plan.pdf", "Team list.xlsx", "Lunch wishes.pdf"])
      files.items.add(new File(["x"], name));
    const over = document.querySelector("textarea") ?? document.body;
    for (const kind of ["dragenter", "dragover"])
      over.dispatchEvent(
        new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: files }),
      );
    const PAGE =
      "M6.75 3.38H13.88L18.75 8.25V19.12A1.5 1.5 0 0 1 17.25 20.62H6.75A1.5 1.5 0 0 1 5.25 19.12V4.88A1.5 1.5 0 0 1 6.75 3.38ZM13.88 3.38V6.75A1.5 1.5 0 0 0 15.38 8.25H18.75M8.62 12.38H15.38M8.62 15.75H12.75";
    const PHOTO =
      "M4 6.500A2.500 2.500 0 0 1 6.500 4h11A2.500 2.500 0 0 1 20 6.500v11a2.500 2.500 0 0 1-2.500 2.500h-11A2.500 2.500 0 0 1 4 17.500ZM4 16l4.500-4.500 4 4 2.500-2.500 5 5M15.500 8.500h.010";
    const card = (x: number, y: number, turn: number, icon: string) =>
      `<span style="position:absolute;left:${x}px;top:${y}px;width:58px;height:72px;border-radius:10px;background:var(--raised);box-shadow:0 0 0 1px var(--line),0 14px 30px var(--drop);transform:rotate(${turn}deg);color:var(--mute);display:grid;place-items:center"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${icon}"/></svg></span>`;
    const held = document.createElement("div");
    held.style.cssText = "position:fixed;left:897px;top:666px;pointer-events:none";
    held.innerHTML = `${card(-30, -46, -9, PAGE)}${card(6, -54, 4, PHOTO)}${card(40, -38, 13, PAGE)}<svg width="26" height="30" viewBox="0 0 26 30" style="position:absolute;left:58px;top:14px"><path d="M4 2.500V23.500L9.600 18.600L13.200 27L17 25.400L13.400 17.200L20.800 16.700Z" fill="#111" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
    document.documentElement.append(held);
  });

// ---- Worlds that more than one screen has

/** Where the window's buttons are: over the left side, on Home without it, and beside a tool. */
const SIDE = { x: 18, y: 17.5 };
const HOME = { x: 52, y: 25.5 };
const BARE = { x: 20, y: 21.5 };

const { sorting, packing, hotels, writing } = WORKS;
/** The main chat with these words, while Juno sorts her receipts. */
const office = (lines: Parameters<typeof mainChat>[0], more: Partial<World> = {}) => ({
  chats: withMain(mainChat(lines)),
  working: [sorting],
  ...more,
});
/** What else waits in the main chat, in the Inbox too. */
const asks = (id: string, title: string, conversationId = MAIN): World["open"][number] => ({
  ...LETTER,
  id,
  title,
  prompt: title,
  tool: null,
  conversationId,
});
const mac = (more: Partial<Mac>): { mac: Mac } => ({ mac: { ...usual.mac, ...more } });
const LOFT = "https://loftworks.example";
/** The agent's page, for one of eve's sessions, beside one of the person's own. */
const page = (session: string, busy: boolean): Mac["page"] => ({
  whose: "agent",
  other: true,
  url: LOFT,
  loading: false,
  back: true,
  forward: true,
  failed: false,
  agent: { session, url: LOFT, busy },
});
/** Atlas has read it for this chat, and reads it for the job now. */
const reads = mac({ page: page(`s-${MAIN}`, false) });
const browses = mac({ page: page(`s-${OFFICE.id}`, true) });
/** Atlas at work on the job whose page the Browser shows. */
const browsing = {
  agent: ATLAS,
  conversationId: OFFICE.id,
  askedIn: MAIN,
  title: "Reading page 3",
};
const dayOffice: Partial<World> = {
  chats: withMain(mainChat(chats.rooms, OFFICE)),
  working: [browsing, sorting],
  ...browses,
};
const spent = mac({
  checks: { ...usual.mac.checks, claude: { status: "limit", until: at("15:10") } },
  usage: {
    claude: {
      session: { used: 100, until: at("15:10") },
      week: { used: 74, until: at("09:00", "2027-01-04") },
      models: [{ name: "Fable", used: 24, until: at("09:00", "2027-01-04") }],
      at: at("10:49"),
    },
  },
});
const home: Partial<World> = {
  working: [{ ...PACKS, title: "October for the accountant" }],
};
const { launch } = usual.shared.open;
/** One message of it in the words that a card is drawn with. */
const reworded = (which: "asks" | "byAgent", text: string): Partial<World> => ({
  shared: {
    ...usual.shared,
    open: {
      ...usual.shared.open,
      launch: {
        ...launch,
        messages: launch.messages.map((one) => (one[which] ? { ...one, text } : one)),
      },
    },
  },
});
const priced = reworded("asks", "Price page is ready Wednesday");
const HOTELS_DONE = {
  ...HOTELS,
  state: "done" as const,
  ended: at("10:52"),
  askedTurn: "turn_1",
  documents: [{ id: "d1", title: "Three hotels in Lisbon", version: 2 }],
};
/** A line that an agent wrote in a job's own chat, as the hub's search gives it. */
const saidIn = ({ id, title, agent }: typeof KIRAN, time: string, text: string) =>
  ({ conversationId: id, title, agent, who: "agent", text, at: at(time) }) as const;
const KIRAN_DONE = {
  ...KIRAN,
  state: "done" as const,
  ended: at("10:47"),
  askedTurn: "turn_1",
};
const cameBack: Partial<World> = {
  now: at("10:53"),
  chats: withMain(
    mainChat(chats.back, HOTELS_DONE, KIRAN_DONE),
    jobChat(HOTELS_DONE, chats.hotelsDone),
  ),
  working: [
    { agent: ATLAS, conversationId: FLIGHTS.id, askedIn: MAIN, title: "Looking at flights" },
    packing,
  ],
  open: [],
};
/** Asked for in a session that is not on the page, so that their cards stand on the message box. */
const elsewhere = { askedSession: null, askedTurn: null };
/** The main chat, where the next message has Atlas hand work on. */
const handsOver = (
  lines: Parameters<typeof mainChat>[0],
  next: Parameters<typeof mainChat>[0],
  ...jobs: Job[]
): Partial<World> => ({
  now: at("10:40"),
  chats: withMain({
    ...mainChat(lines),
    // The hub gives the newest first.
    next: {
      lines: next,
      jobs: jobs.map((job) => ({ ...job, state: "in_line" as const })).toReversed(),
    },
  }),
  working: [sorting],
  open: [],
});
/** Waits for the moment that is drawn, where the stamps are on, and stops the clock of the page there. */
const holdStamped = async (page: Page) => {
  await page.getByText("Mila gets it").waitFor({ timeout: 20_000 });
  await page.evaluate(() => {
    const last = Number(setTimeout(() => {}));
    for (let id = last; id > last - 1000; id--)
      try {
        clearTimeout(id);
      } catch {
        // The stopped clock has frames under the same numbers, and will not take one for a timer.
      }
  });
  // They drop on, and settle.
  await page.waitForTimeout(700);
};
const readsReceipts: Partial<World> = {
  now: at("09:05"),
  working: [sorting],
};
/** The first morning: one agent, nobody else, nothing connected. */
const first: Partial<World> = {
  agents: usual.agents.filter(({ id }) => id === ATLAS),
  chats: [mainChat([])],
  working: [],
  open: [],
  decided: [],
  today: { brief: null, failed: null, schedule: null, finished: [] },
  apps: usual.apps.map((app) => ({ ...app, state: "not_connected" as const })),
  memories: [],
  documents: [],
};
const alone: Partial<World> = {
  members: usual.members.filter(({ id }) => id === RIYA),
  invitations: [],
  shared: { ...usual.shared, list: [] },
};

const LUMI =
  "Read every application, sort them by role, and give me the five best on Monday morning.";
const makes = press("New agent", "last");
const makesLumi = then(
  makes,
  write("Its name", "Lumi"),
  write("One or two words", "Hiring"),
  write("How it should work", LUMI),
);
const invites = press("Invite", "last");
const invitesMaya = then(invites, write("Their work email", "maya@example.com"));

// ---- Signing in: one window of its own, and nobody is signed in

const SIGN = {
  size: [920, 680] as [number, number],
  buttons: { x: 18, y: 17 },
  behind: "sign" as const,
};
const nobody = (auth: World["auth"], more: Partial<World> = {}): Partial<World> => ({
  me: null,
  auth,
  ...more,
});
const email = (address: string) => then(write(/work email/i, address), press("Send code"));
const code = (digits: string) => async (page: Page) => {
  // One field or one for each digit: typing goes on from one to the next.
  await page.getByRole("textbox", { name: /code/i }).first().focus();
  await page.keyboard.type(digits);
};
const signsUp = then(
  email("riya@example.com"),
  code("417529"),
  press(/^(Go on|Sign in|Continue)$/),
);
const namesTeam = then(signsUp, write("Team or company name", "Sample Studio"));
const saysName = then(namesTeam, press("Create"), write("Your name", "Riya"));
/** What the pointer would lie on is not drawn as pointed at. */
const away = (page: Page) => page.mouse.move(0, 0);
const newTeam: World["auth"] = { next: { next: "name_team" } };
/** The hub knows nothing of somebody new. */
const unknown = { profile: { ...usual.profile, name: "", title: "" } };
const TEAMS: Organization[] = [
  { id: "o1", name: "Sample Studio", role: "owner" },
  { id: "o2", name: "Northwind", role: "member" },
];
const signedOut = mac({
  checks: { ...usual.mac.checks, claude: { status: "signed_out" } },
});

// ---- What each part of the build brings

const screens: Record<string, Screen> = {
  // ---- The five pages, and Home on other days
  Home: { path: "/", world: home, buttons: HOME },
  HomeCalm: { path: "/", world: { ...home, open: [] }, buttons: HOME, proof: homeLost },
  HomeFirst: { path: "/", world: { ...first, ...alone }, buttons: HOME },
  HomeLive: {
    path: "/",
    world: {
      ...home,
      ...browses,
      working: [{ ...PACKS, title: "October for the accountant" }, browsing],
    },
    page: "0.95 21.85 318.1 124.15",
    buttons: HOME,
  },
  HomeOpen: {
    path: "/",
    world: { ...home, ...priced },
    steps: press("Two things need you."),
    proof: homeOpen,
    buttons: HOME,
  },
  Mates: { path: "/teammates", buttons: SIDE },
  // The face's button, then the name in the sentence.
  MatesOpen: {
    path: "/teammates",
    world: reworded("byAgent", "Price page due Wednesday"),
    steps: press("Asha", 1),
    buttons: SIDE,
  },
  MatesGuest: { path: "/teammates", steps: press("Sam"), buttons: SIDE },
  MatesNone: {
    path: "/teammates",
    world: { ...alone, open: [], working: [sorting] },
    buttons: SIDE,
  },
  Agents: { path: "/agents", buttons: SIDE },
  // An agent's own address has its cards out.
  AgentsOpen: {
    path: `/agents/${JUNO}`,
    steps: seesComputer,
    computer: [273, 112],
    buttons: SIDE,
  },
  AgentsFirst: {
    path: "/agents",
    world: { agents: first.agents, open: [], working: [], chats: first.chats },
    buttons: SIDE,
  },
  Inbox: { path: "/inbox", buttons: SIDE },
  InboxPick: { path: "/inbox", steps: press(/^Book the 08:10/), buttons: SIDE },
  InboxNone: { path: "/inbox", world: { open: [] }, buttons: SIDE },

  // ---- The main chat
  MainTalk: {
    path: `/chat/${MAIN}`,
    world: { now: at("10:37"), working: [hotels, sorting], open: [] },
    buttons: SIDE,
  },
  MainFirst: {
    path: `/chat/${MAIN}`,
    world: {
      chats: withMain({
        ...mainChat(chats.morning, { ...OCTOBER, ...elsewhere }),
        earlier: ["s-before"],
      }),
      working: [packing],
    },
    buttons: SIDE,
  },
  MainThree: {
    path: `/chat/${MAIN}`,
    world: {
      now: at("10:42"),
      chats: withMain(
        mainChat(chats.three, HOTELS, { ...KIRAN, ...elsewhere }, { ...OCTOBER, ...elsewhere }),
      ),
      working: [hotels, writing, packing],
      open: [],
    },
    buttons: SIDE,
  },
  MainAsk: {
    path: `/chat/${MAIN}`,
    world: {
      now: at("10:44"),
      chats: withMain(
        mainChat(
          chats.porto,
          { ...HOTELS, ...elsewhere, state: "asking" },
          { ...KIRAN, ...elsewhere },
          { ...OCTOBER, ...elsewhere },
        ),
        jobChat(HOTELS, chats.hotelsAsks),
      ),
      working: [writing, packing],
      open: [
        {
          ...asks("alma", "Hold a room at Hotel Alma?", HOTELS.id),
          options: ["Hold it", "Not now"].map((label) => ({ id: label, label })),
          prompt: "12 to 14 March, €280. Free to cancel until 5 March.",
          job: { id: HOTELS.id, title: HOTELS.title, askedIn: MAIN },
        },
      ],
    },
    buttons: SIDE,
  },
  MainBack: { path: `/chat/${MAIN}`, world: cameBack, buttons: SIDE },
  MainDoc: {
    path: `/chat/${MAIN}`,
    world: cameBack,
    steps: press(/^Three hotels in Lisbon/),
    buttons: BARE,
  },
  MainJob: {
    path: `/chat/${HOTELS.id}`,
    world: {
      now: at("10:37"),
      chats: withMain(mainChat(chats.talk, HOTELS), jobChat(HOTELS, chats.hotelsJob)),
      working: [hotels, writing, packing],
      open: [],
    },
    buttons: SIDE,
  },
  MainList: {
    path: `/chat/${MAIN}`,
    world: {
      now: at("10:42"),
      chats: withMain(
        mainChat(
          chats.threeAndFlights,
          HOTELS,
          { ...KIRAN, ...elsewhere },
          { ...FLIGHTS, ...elsewhere },
        ),
      ),
      working: [hotels],
      open: [],
    },
    steps: tool("Chats"),
    buttons: BARE,
  },
  Hand: {
    path: `/chat/${MAIN}`,
    world: handsOver(chats.calm, chats.hand, { ...KIRAN, askedTurn: "turn_1" }),
    steps: then(says(chats.REMIND), press("Send"), holdStamped),
    buttons: SIDE,
  },
  HandTwo: {
    path: `/chat/${MAIN}`,
    world: { ...handsOver([], chats.handTwo, KIRAN, OCTOBER), working: [] },
    steps: then(says(chats.REMIND_AND_PACK), press("Send"), holdStamped),
    buttons: SIDE,
  },

  // ---- Every chat, and what a chat asks
  Chat: {
    path: `/chat/${MAIN}`,
    world: dayOffice,
    steps: tool("Browser"),
    buttons: BARE,
  },
  ChatNew: {
    path: `/chat/${MAIN}`,
    world: { working: [sorting] },
    steps: (page) => page.keyboard.press("Meta+t"),
    buttons: SIDE,
  },
  ChatWrite: {
    path: `/chat/${MAIN}`,
    world: office(chats.office),
    steps: then(
      attach(chats.FILES.plan, chats.FILES.list),
      says(
        "Here is the floor plan and the list. Ask Loft Works if the corner room fits all six of us, and if we can come in at eight to set up the screen.",
      ),
    ),
    buttons: SIDE,
  },
  ChatAsk: {
    path: `/chat/${MAIN}`,
    world: office(chats.officeAsks, {
      open: [LETTER, asks("hold", "Hold Deskhouse for Tuesday?")],
    }),
    buttons: SIDE,
  },
  ChatDone: {
    path: `/chat/${MAIN}`,
    world: office(chats.officeDone),
    steps: tool("Files"),
    buttons: BARE,
  },
  ChatMila: { path: "/chat/reminder", world: { working: [sorting] }, buttons: SIDE },
  Shared: {
    path: "/shared/launch",
    world: { now: at("13:18"), working: [sorting] },
    buttons: SIDE,
  },
  ResLetter: {
    path: `/chat/${MAIN}`,
    world: office(chats.letter),
    buttons: SIDE,
  },
  ResSent: {
    path: `/chat/${MAIN}`,
    world: office(chats.letterSent, { open: [TRAIN] }),
    buttons: SIDE,
  },
  ResTrain: {
    path: `/chat/${MAIN}`,
    world: office(chats.train, { open: [LETTER, { ...TRAIN, conversationId: MAIN }] }),
    buttons: SIDE,
  },
  ResMails: { path: `/chat/${MAIN}`, world: office(chats.mails), buttons: SIDE },
  ResMove: {
    path: `/chat/${MAIN}`,
    world: office(chats.move, {
      now: at("11:00"),
      open: [LETTER, asks("move", "Move the design review?")],
    }),
    buttons: SIDE,
  },
  ResMoved: {
    path: `/chat/${MAIN}`,
    world: office(chats.moved, { now: at("11:03") }),
    buttons: SIDE,
  },
  ResCommand: {
    path: `/chat/${MAIN}`,
    world: office(chats.command, {
      working: [],
      open: [LETTER, asks("upload", "Upload October.zip?")],
    }),
    buttons: SIDE,
  },
  ResError: { path: `/chat/${MAIN}`, world: office(chats.lunch), buttons: SIDE },

  // ---- Beside the chat
  ToolAgent: {
    path: `/chat/${MAIN}`,
    world: { now: at("10:37") },
    steps: tool("Atlas"),
    buttons: BARE,
  },
  ToolAgentRule: {
    path: `/chat/${MAIN}`,
    world: { now: at("10:37") },
    steps: then(tool("Atlas"), press(/^Before it changes something/), (page) =>
      page.getByRole("radio", { name: "Do anything" }).click(),
    ),
    buttons: BARE,
  },
  ToolAgentSeat: {
    path: `/chat/${MAIN}`,
    world: { now: at("10:37") },
    // The one on its page, and not that of the message box.
    steps: then(tool("Atlas"), press(/^Who answers/, "last"), (page) => page.mouse.move(1, 1)),
    buttons: BARE,
  },
  ToolTimes: {
    path: `/chat/${MAIN}`,
    steps: tool("Reminders and routines"),
    buttons: BARE,
  },
  ToolTimesRoutines: {
    path: `/chat/${MAIN}`,
    world: {
      times: {
        ...usual.times,
        schedules: usual.times.schedules.map((one) =>
          one.id === "missing" ? { ...one, on: false, next: null } : one,
        ),
      },
    },
    steps: then(tool("Reminders and routines"), (page) =>
      page.getByRole("tab", { name: "Routines" }).click(),
    ),
    buttons: BARE,
  },
  ToolTimesAdd: {
    path: `/chat/${MAIN}`,
    steps: then(
      tool("Reminders and routines"),
      (page) => page.getByRole("tab", { name: "Routines" }).click(),
      press("Add a routine"),
      choose(/^Who does it/, /^Mila/),
      choose(/^Which day/, /^Friday/),
      write("What", "Tell me which invoices are due"),
      write("At", "16:00"),
      // Off the row that lies where the menu was.
      (page) => page.mouse.move(1, 1),
    ),
    buttons: BARE,
  },
  ToolFiles: {
    path: "/chat/notes",
    // Three days before the one that the others have is written.
    world: { now: at("14:24", "2026-12-28"), documents: [] },
    steps: tool("Files"),
    buttons: BARE,
  },
  ToolSteps: {
    path: `/chat/${MAIN}`,
    world: office(chats.officeDone),
    // Our words count what was done, and the drawn ones know what it was for.
    steps: press(/^(Read 3 pages and booked one|Searched the web, read 3 pages)/),
    buttons: BARE,
  },
  ToolComputer: {
    path: "/chat/receipts",
    world: readsReceipts,
    steps: then(tool("Cloud computer"), seesComputer),
    buttons: BARE,
  },
  ToolSmall: {
    path: "/chat/receipts",
    world: readsReceipts,
    steps: seesComputer,
    computer: [334, 146],
    buttons: SIDE,
  },
  ToolSmallWeb: { path: `/chat/${MAIN}`, world: dayOffice, buttons: SIDE },
  ToolWide: {
    path: `/chat/${MAIN}`,
    world: dayOffice,
    steps: then(tool("Browser"), fill),
    buttons: BARE,
  },

  // ---- The message box, full
  BoxBig: {
    path: `/chat/${MAIN}`,
    world: office(chats.office),
    steps: then(
      attach(
        chats.FILES.photo,
        chats.FILES.layout,
        chats.FILES.plan,
        chats.FILES.list,
        chats.FILES.lunch,
      ),
      says(chats.LONG),
      readsFromTop,
    ),
    buttons: SIDE,
  },
  BoxHome: {
    path: "/",
    world: home,
    steps: then(
      attach(chats.FILES.photo, chats.FILES.layout, chats.FILES.plan, chats.FILES.list),
      says(chats.LONG),
      readsFromTop,
    ),
    buttons: HOME,
  },
  BoxBeside: {
    path: `/chat/${MAIN}`,
    world: office(chats.office, reads),
    steps: then(
      tool("Browser"),
      attach(chats.FILES.photo, chats.FILES.film, chats.FILES.plan, chats.FILES.list),
      says(chats.LONG),
      readsFromTop,
    ),
    buttons: BARE,
  },
  BoxDrop: {
    path: `/chat/${MAIN}`,
    world: { now: at("10:37"), working: [hotels, sorting] },
    steps: dragsFiles,
    buttons: SIDE,
  },
  BoxSent: { path: `/chat/${MAIN}`, world: office(chats.officeSent), buttons: SIDE },
  BoxSeat: {
    path: `/chat/${MAIN}`,
    world: { now: at("10:37"), working: [hotels, sorting] },
    steps: seat,
    buttons: SIDE,
  },
  BoxSeatHome: { path: "/", world: home, steps: seat, buttons: HOME },
  BoxSeatSpent: {
    path: `/chat/${MAIN}`,
    world: { now: at("10:37"), working: [hotels, sorting], ...spent },
    steps: seat,
    buttons: SIDE,
  },

  // ---- Over the page
  Find: {
    path: "/",
    world: { working: [{ ...COMPARES, title: "Three hotels in Lisbon" }] },
    steps: (page) => page.keyboard.press("Meta+k"),
    buttons: HOME,
  },
  FindSome: {
    path: "/",
    world: {
      working: [{ ...PACKS, title: OCTOBER.title, conversationId: OCTOBER.id, askedIn: MAIN }],
      // The drawing has no chat with that word in its name.
      chats: withMain(mainChat(chats.talk, HOTELS, OCTOBER, KIRAN_DONE)).filter(
        ({ id }) => id !== LETTER.conversationId,
      ),
      found: [
        saidIn(KIRAN, "10:47", "Mila sent the invoice reminder"),
        saidIn(OCTOBER, "10:45", "Juno packs the receipts and invoices"),
        ...usual.found,
      ],
      documents: [
        ...usual.documents,
        {
          ...{
            id: "d2",
            title: "October invoices.zip",
            version: 1,
            updated: at("10:30"),
            body: "",
          },
          versions: [],
        },
      ],
    },
    steps: finds("invoice"),
    buttons: HOME,
  },
  FindNone: {
    path: `/chat/${MAIN}`,
    steps: finds("passport"),
    buttons: SIDE,
  },
  Make: { path: "/agents", steps: makes, buttons: SIDE },
  MakeFull: { path: "/agents", steps: makesLumi, buttons: SIDE },
  MakeDone: { path: "/agents", steps: then(makesLumi, press("Make Lumi")), buttons: SIDE },
  Invite: { path: "/teammates", steps: invitesMaya, buttons: SIDE },
  InviteSent: { path: "/teammates", steps: then(invitesMaya, press("Send it")), buttons: SIDE },

  // ---- Settings
  SetYou: { path: "/settings?tab=you", buttons: SIDE },
  SetYouZone: {
    path: "/settings?tab=you",
    world: { now: at("12:47") },
    // It opens a list to find one in, and is told as that.
    steps: (page) => page.getByRole("combobox", { name: /^Time zone/ }).click(),
    buttons: SIDE,
  },
  SetModels: { path: "/settings?tab=models", buttons: SIDE },
  SetModelsSpent: {
    path: "/settings?tab=models",
    world: spent,
    buttons: SIDE,
  },
  SetModelsCodex: {
    path: "/settings?tab=models",
    steps: (page) => page.getByRole("radio", { name: /^Codex/ }).click(),
    buttons: SIDE,
  },
  SetModelsThird: {
    path: "/settings?tab=models",
    // Codex as the one that says less, as only Claude and Codex are offered.
    world: {
      ...mac({
        checks: { ...usual.mac.checks, codex: { status: "ready" } },
        models: { ...usual.mac.models, codex: [{ id: "auto", name: "Auto", efforts: [] }] },
      }),
      seat: { seat: "codex", work: "mac" },
    },
    buttons: SIDE,
    later: "a third app: the drawing has Gemini, which is not offered",
  },
  SetMemory: { path: "/settings?tab=memory", buttons: SIDE },
  SetMemoryEdit: {
    path: "/settings?tab=memory",
    steps: then(press("Forget: Vegetarian, no mushrooms"), press(/^Edit: Asha leads design/)),
    buttons: SIDE,
  },
  SetNotify: { path: "/settings?tab=notify", buttons: SIDE },
  SetNotifyRing: {
    path: "/settings?tab=notify",
    steps: press("Show an example"),
    buttons: SIDE,
  },
  SetApps: { path: "/settings?tab=apps", buttons: SIDE },
  SetAccount: { path: "/settings?tab=account", buttons: SIDE },
  // Drawn with an older app, whose version it says, whose quick ask is a new chat, and which is always dark.
  SetMac: { path: "/settings?tab=mac", buttons: SIDE },
  SetTeam: { path: "/settings?tab=team", buttons: SIDE },
  SetTeamCut: {
    path: "/settings?tab=team",
    steps: async (page) => button(page.getByRole("row", { name: /Asha/ }), /^Remove/).click(),
    buttons: SIDE,
  },
  SetOrg: { path: "/settings?tab=org", buttons: SIDE },
  SetOrgHand: {
    path: "/settings?tab=org",
    steps: then(choose(/^New owner/, /^Asha/), press(/^Transfer ownership/)),
    buttons: SIDE,
  },
  SetAudit: {
    path: "/settings?tab=audit",
    world: { now: at("11:05") },
    buttons: SIDE,
  },
  SetAuditKind: {
    path: "/settings?tab=audit",
    world: { now: at("11:05") },
    // It opens a list to find one in, and is told as that.
    steps: async (page) => {
      await page.getByRole("combobox", { name: /^Kind of change/ }).click();
      await page.getByRole("combobox", { name: "Find in the list" }).fill("agent");
    },
    buttons: SIDE,
  },
  SetFind: {
    path: "/settings?tab=you",
    steps: (page) => page.getByRole("searchbox", { name: "Find a setting" }).fill("own"),
    buttons: SIDE,
  },

  // ---- Signing in
  SignIn: { ...SIGN, path: "/sign-in", world: nobody({ next: { next: "done" } }) },
  SignCode: {
    ...SIGN,
    path: "/sign-in",
    world: nobody({ next: { next: "done" } }),
    steps: then(email("riya@example.com"), code("417")),
  },
  SignPick: {
    ...SIGN,
    path: "/sign-in",
    world: nobody({
      next: {
        next: "choose_organization",
        organizations: TEAMS,
      },
    }),
    steps: then(signsUp, away),
  },
  SignGone: {
    ...SIGN,
    path: "/sign-in",
    world: nobody({ next: "removed" }),
    steps: signsUp,
  },
  SignUp: { ...SIGN, path: "/sign-up", world: nobody(newTeam) },
  SignWrong: {
    ...SIGN,
    path: "/sign-up",
    world: nobody({ next: "wrong" }),
    steps: signsUp,
  },
  SignClosed: {
    ...SIGN,
    path: "/sign-up",
    world: nobody({ ...newTeam, closed: true }),
    steps: email("sam@example.com"),
  },
  SignTeam: { ...SIGN, path: "/sign-up", world: nobody(newTeam), steps: namesTeam },
  SignYou: {
    ...SIGN,
    path: "/sign-up",
    world: nobody(newTeam, unknown),
    steps: saysName,
  },
  SignBrain: {
    ...SIGN,
    path: "/sign-up",
    world: nobody(newTeam, { ...unknown, ...signedOut }),
    steps: then(saysName, press("Go on"), away),
  },
  SignApps: {
    ...SIGN,
    path: "/sign-up",
    world: nobody(newTeam, {
      ...unknown,
      apps: usual.apps.map((app) =>
        app.app === "slack" ? { ...app, state: "not_connected" as const } : app,
      ),
    }),
    steps: then(saysName, press("Go on"), press(/^(Later|Go on)$/)),
  },
  SignGuest: {
    ...SIGN,
    path: "/invite?token=sample",
    world: nobody({
      next: { next: "done" },
      invite: {
        ok: true,
        state: "pending",
        organizationName: "Sample Studio",
        email: "dev@example.com",
        expiresAt: at("10:50", "2027-01-05"),
      },
    }),
  },

  // ---- Outside the window
  OutBar: {
    path: "/menu-bar",
    world: {
      working: [{ ...PACKS, title: "October for the accountant" }],
      // The drawing has two that say all in one line. A mail has more, which stands under it (yes.ts).
      open: [
        { ...LETTER, title: "", prompt: "Send the reminder to Kiran Stores?" },
        {
          ...{ ...LETTER, id: TRAIN.id, title: "", prompt: "Book the 08:10 to Mumbai?" },
          ...{ tool: "browser_act", since: TRAIN.since, conversationId: TRAIN.conversationId },
        },
      ],
    },
    size: [372, 486],
    from: { x: 860, y: 40 },
    behind: "bar",
  },
};

/** The sheets of our parts, on their own page (parts.tsx), with the window's three buttons. */
const parts: Record<string, { x: number; y: number }> = {
  Kit: { x: 20, y: 22 },
  KitArt: { x: 18, y: 17 },
  KitStamp: { x: 18, y: 17 },
  CardBack: { x: 22, y: 22 },
  MainEnds: { x: 18, y: 17 },
  HandSheet: { x: 18, y: 17 },
  ResSheet: { x: 18, y: 17 },
};

/** Sheets that explain the drawings, and what other programs draw. */
const boards: Record<string, string> = {
  OutNotes: "the Mac draws its notifications (desktop/)",
  OutStates: "the Mac draws its menu bar (desktop/)",
};

/** The mails as they are sent, each on a Mac and beside it on a phone: how high it is there. */
const letters: Record<string, [mac: number, phone: number]> = {
  Code: [727, 607],
  Invite: [1025, 823],
  Yes: [1012, 806],
  Hello: [990, 743],
  Start: [1016, 778],
  Week: [1040, 790],
  Place: [975, 743],
};
const mails = Object.fromEntries(
  Object.entries(letters).flatMap(([name, [mac, phone]]): [string, Screen][] => {
    const path = `/visual/mail.html?mail=${name.toLowerCase()}`;
    return [
      [`Out${name}`, { path, size: [720, mac], from: { x: 0, y: 0 } }],
      [
        `Out${name}Phone`,
        { path, size: [364, phone], from: { x: 744, y: 0 }, drawn: `Out${name}` },
      ],
    ];
  }),
);
export const SCREENS: Record<string, Screen> = {
  ...screens,
  ...mails,
  ...Object.fromEntries(
    Object.entries(parts).map(([name, buttons]) => [
      name,
      { path: `/visual/parts.html?board=${name}`, buttons },
    ]),
  ),
  ...Object.fromEntries(Object.entries(boards).map(([name, board]) => [name, { path: "", board }])),
};
