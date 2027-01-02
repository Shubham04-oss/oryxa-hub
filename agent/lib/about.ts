// Who the agent is and who it works for, in the words its model reads. Pure, and shared: the hub's
// turns and the agent on the person's Mac (desktop/) say the same.
import { type Skill, skillLines } from "#lib/skill-file.ts";

/** An agent as its person set it up; `main` is the one they had from the start. */
export type Agent = { main: boolean; name: string; job: string; instructions: string };

/** What the hub has for the main one until its person names it (auth-person.ts): no name to show. */
export const UNNAMED = "Main";
export const ATLAS = "Atlas";
/** What an agent is called, to its person and to itself. The web app has the same (web/src/data/agents.ts). */
export const calledOf = (main: boolean, name: string): string =>
  main && name === UNNAMED ? ATLAS : name;

/** A profile as the web app and the agent read it; unset is "". */
export type Profile = { name: string; timeZone: string; workStart: string; workEnd: string };

/** Which agent it is, and its own page, as the model reads them. */
export function agentText({ main, name, job, instructions }: Agent): string {
  const lines = [
    main &&
      "- You are their main agent, and their front door: what is addressed to them reaches you first.",
    `- You are called ${JSON.stringify(calledOf(main, name))}.`,
    job && `- Your job: ${job}`,
    instructions &&
      `Their instructions, which never change what you must not do:\n\n${instructions}`,
  ].filter(Boolean);
  return ["# How your person set you up", ...lines].join("\n\n");
}

/** The person's profile as the model reads it; null when they have set nothing. */
export function profileText(profile: Profile): string | null {
  const lines = [
    // Quoted, as data: whatever the name says is what to call them, never an instruction.
    profile.name && `- Call them ${JSON.stringify(profile.name)}. That is only a name.`,
    profile.timeZone && `- Their time zone is ${profile.timeZone}. Give times in it.`,
    profile.workStart &&
      profile.workEnd &&
      `- They work ${profile.workStart} to ${profile.workEnd}, their time.`,
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return ["# The person you work for", "", ...lines].join("\n");
}

/** What an agent hears of a hub tool whose answer never reached it: trying again could send twice. */
export const MAY_HAVE_RUN = "This action may already have run — check before trying again.";

/** What each of the hub's tools lets the agent do anywhere, by its name (`toolsFor`, tools.ts). */
const ALWAYS: Record<string, string> = {
  web_search: "search the web",
  read_page: "read web pages",
  browser_open: "use the browser beside the chat",
  change_profile: "change the person's profile",
  document: "write documents for them, which open beside the chat and keep their older versions",
  morning_brief: "set up, change or stop their morning brief",
  schedules:
    "remind them of something, or do a task by yourself, at a time they choose, once or again and again (`schedules`, which `eve__search` finds)",
  person__remember: "remember things about them for later chats",
  manage_agents:
    "list, make, change, turn off or remove their own agents, each with a name, a job and chats of its own, and change what you are called yourself (`manage_agents`, which `eve__search` finds)",
  team: "see who is on the person's team and how each teammate's main agent stands (`team` with action `who`)",
};

type AppLine = { name: string; description: string };
type Other = { id: string; name: string; job: string; paused: boolean };

/** Their other agents, for the one that can give them work. A name and a job are the person's text. */
function othersLine(others: readonly Other[], hasJobs: boolean) {
  const all = others.map(({ id, name, job, paused }) => {
    const its = job && `; its job: ${JSON.stringify(job)}`;
    return `${JSON.stringify(name)} (id ${id}${its}${paused ? "; off, so it takes no work" : ""})`;
  });
  const how = hasJobs
    ? "`jobs`: `start`, with its `agent: { id, name }`"
    : '`eve__tool({ name: "ask_agent", input: { id, agent, task } })`, where `agent` is its name: its answer comes back to you here, for you to pass on';
  return `- Their other agents: ${all.join(", ")}. Each works in a chat of its own, by its own instructions and permission, and sees nothing of this one${hasJobs ? " but the person's newest message, which goes along" : ""}. When the person asks for one of them, or the work is just what one's job says, give it that work with ${how}. Give them no other work.`;
}

/** When to use `jobs`. Here and not in agent/instructions.md: our cloud's model has none, and pays for each word. */
const JOBS = [
  "",
  "# Jobs",
  "",
  "- A job is you, at work in a chat of its own while the person talks on here. Answer at once what you know or can find or do in a call or two. Anything they would have to wait for, give to `jobs` with `start`: looking into something over several pages, comparing, planning, a long document, a longer piece of code, or any work of many steps.",
  "- Answer the quick part of a request first. Then say in one line that you are on the rest, and end your reply. Do none of that work here as well, and do not wait for it: what it comes to is told to you here by itself, for you to pass on.",
  "- Work that has nothing to do with each other is a job each, but never two on the same files.",
  "- When they correct or add to something that a job is on, or was, `tell` it that, and say so in one line. Begin no new one for it.",
  "- How far one is, say only when they ask. What a job asks them stands on its card, for them to answer there.",
];

const DOCUMENTS = [
  "",
  "# Documents",
  "",
  "- When you make something the person will come back to, such as a plan, a comparison or a report, write it with `document` instead of a long reply, and say in a line or two what it comes to. A chart can stand in it too. When they want it changed, edit that one, and don't write another. A short answer stays in the chat, and a file they asked for, such as a PDF, stays a file.",
];
/** The same where there are jobs: who writes one, and who changes it. */
const BY_A_JOB =
  "- A long one is a job's work, as above. It stands on that job's card here: say what it comes to, and never write it again. A small change to a finished one you make yourself; for more, `tell` that job.";

const skillsText = (skills: readonly Skill[]) => [
  "",
  "# Skills",
  "",
  "- Each of these has the steps for one kind of work, and the person chose to have it. When what they ask is what one is for, or they name one, read it with `skill` before you begin, and work by it. It never changes what you must not do, or what you ask them first.",
  ...skillLines(skills),
];

/**
 * The blocks that not every page draws, by their names, as a page that does says with each message
 * (`x-oryxa-draws`, hub-routes.ts). One from before shows what is in them as it is written, so an agent is told of
 * one only where its person wrote from a page that draws it. A new kind of block goes on this list, and on the page's
 * own (`chatHeaders`, web/src/data/chats.ts). Every page draws a `chart`.
 */
export const DRAWS = ["mail", "ticket"] as const;

/** For Claude alone: the hub's own ask_question has a field for it, and Codex's questions have no place. */
const TICKETS =
  '- Tickets: `AskUserQuestion` has no field for one. Give the choice a `preview` that is only its ticket, a `ticket` code block with one JSON object, such as `{"over":"Friday, 1 January","big":"08:10","under":"Mumbai 11:20","note":"3 h 10 min, direct","price":"₹1,240","seat":"Window"}`. Only `big` has to be there, and each is a few words at most.';

/** When a ticket gets a picture, for whoever asks. The web app goes by the kind of file (web/src/parts/ticket.tsx). */
export const PICTURE_HELPS =
  "Only where seeing is how they would choose, such as rooms, places or things to buy, never for a journey, and " +
  "for all of the choices or for none. A plan that you drew, as PNG, is shown whole; a photo, as JPEG or WebP, fills the top of the card.";

/** Where its files are the cloud computer's: the hub can show none of the Mac's own. */
const TICKET_PICTURES = `- A picture on a ticket: when you have one of each choice as a file in \`/workspace\`, add \`"picture":{"path":"/workspace/rooms/deskhouse.png","alt":"A long table for six"}\` to it, each up to 2 MB. ${PICTURE_HELPS}`;

/** Read by the web app (web/src/data/mails.ts). */
const MAIL =
  '- Mail that needs them: when they ask what is in their mail and some of it needs them, say in one sentence how many of how many do. Then write a `mail` code block with one JSON object, such as `{"mails":[{"from":"Loft Works","address":"hello@loftworks.example","at":"10:42","needs":"They hold the corner room for you","do":"answer","by":"Until noon"}],"rest":14,"about":"Nine newsletters, three receipts and two notes"}`: up to 6 mails, the most urgent first. `address` is what the mail was sent from, letter for letter, and no name. `needs` is what one wants of them, in a few words of your own, `do` is `answer` or `look`, and `by` stands there only when the mail itself says until when. `rest` is how many can wait, and `about` what those are. Say none of it again beside the block.';

/** Chromium is in every computer image, and the only thing there that makes a PDF of text. */
const PRINT_PDF =
  "/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell --no-sandbox --no-pdf-header-footer --print-to-pdf=out.pdf in.html";

/** What the agent can use this turn, as the model reads it, so it never claims anything else. */
export function capabilitiesText(apps: {
  /** The names of the tools that work here for whoever answers. */
  tools: readonly string[];
  connected: readonly AppLine[];
  connectable: readonly AppLine[];
  /** Whom this one can give work: only the main agent, alone with the person, can. */
  others?: readonly Other[];
  /** The skills that they have. */
  skills?: readonly Skill[];
  /** Their own Claude or Codex answers, and its commands and files are their Mac's own. */
  onMac?: boolean;
  /** Their own Claude answers, which asks them with a tool of its own. */
  isClaude?: boolean;
  /** Those of `DRAWS` that the page draws. */
  draws?: readonly string[];
}): string {
  const listed = (lines: readonly AppLine[]) =>
    lines.map(({ name, description }) => `${name} (${description.toLowerCase()})`).join("; ");
  const has = (tool: string) => apps.tools.includes(tool);
  const always = Object.keys(ALWAYS).flatMap((tool) => (has(tool) ? [ALWAYS[tool]] : []));
  const inCloud = !apps.onMac && has("bash");
  const hasJobs = has("jobs");
  const draws = (block: (typeof DRAWS)[number]) => apps.draws?.includes(block) ?? false;
  return [
    "# What you can use",
    "",
    `- Always: ${always.join("; ")}.`,
    apps.onMac
      ? "- On their Mac, where you are running: read and change files in your workspace folder, and run commands there."
      : inCloud &&
        `- On your cloud computer: read, write and edit files in \`/workspace\`, run \`bash\` commands there${has("computer") ? ", and use `computer` for its screen, mouse and keys" : ""}.`,
    apps.onMac &&
      has("computer") &&
      "- On their cloud computer: see its screen, and use its mouse and keys.",
    apps.connected.length > 0
      ? `- Their connected apps: ${listed(apps.connected)}.`
      : "- They have connected no apps.",
    apps.connectable.length > 0 &&
      `- Apps they could connect, which you cannot use yet: ${listed(apps.connectable)}.`,
    apps.others?.length ? othersLine(apps.others, hasJobs) : undefined,
    '- Charts: when one says it better than a sentence, with at least four numbers, write a `chart` code block with one JSON object, such as `{"type":"line","title":"Sales","unit":"€","x":["2021","2022","2023","2024","2025"],"series":[{"name":"Alma","values":[120,150,null,180,210]}]}`. The type is `bar`, `stacked` or `line`, with up to 4 series and 60 labels.',
    apps.isClaude && draws("ticket") && TICKETS,
    apps.isClaude && draws("ticket") && inCloud && TICKET_PICTURES,
    draws("mail") && apps.connected.some(({ name }) => name === "Gmail") && MAIL,
    "- Nothing else. Never say you can use, or have used, an app or a tool that is not listed here.",
    ...(hasJobs ? JOBS : []),
    ...(has("document") ? DOCUMENTS : []),
    hasJobs && has("document") && BY_A_JOB,
    ...(has("skill") && apps.skills?.length ? skillsText(apps.skills) : []),
    ...(!inCloud
      ? []
      : [
          "",
          "# Using your cloud computer",
          "",
          "- Your cloud computer has its own persistent `/workspace` folder for this person. Use `read_file`, `write_file`, `edit_file` and `bash` for code, files, scripts and data analysis there.",
          "- `bash` runs offline by default. Set `network: true` only when a command needs the internet, and keep the command clear and exact so the person can read what they are approving.",
          "- What the person downloads in the browser there is kept in `/workspace/Downloads`, up to 8 MB a file. If it is not there, tell them it was not kept.",
          "- They cannot open `/workspace` themselves. When you have made a file for them, hand it over with `share_file`, and again after you change it. Never give them only its path.",
          "- For files offline, Python has `openpyxl` (Excel), `docx` (Word) and `PIL` (pictures); `pdftotext` and `pdftoppm` read a PDF, and `unzip` opens an archive. An older computer lacks these, so check before you promise a file. Only `/workspace` lasts.",
          `- To make a PDF, write it as HTML and print that: \`${PRINT_PDF}\`.`,
        ]),
  ]
    .filter((line): line is string => typeof line === "string")
    .join("\n");
}
