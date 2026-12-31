// What was said and done in the drawn chats. Words and times are the drawings' own; the tools are those of
// `agent/tools/`, as the hub's agent or the person's own Claude calls them.
import type { InteractionRequest } from "eve/events";
import { approval, chat, type Line, REMINDER, type Step, type Tool } from "./events.ts";

// ---- One call of a tool, as the app reads it

const mac = (tool: string, text: string, more: Partial<Tool> = {}): Tool => ({
  tool,
  label: text,
  input: { text },
  ...more,
});
/** A search with the person's own Claude or Codex. */
export const searched = (query: string, time?: string): Tool => ({
  tool: "web_search",
  label: `Searched the web for “${query}”`,
  input: { query },
  output: { results: [] },
  at: time,
});
export const read = (site: string, time?: string, more: Partial<Tool> = {}): Tool => ({
  tool: "browser_open",
  label: `${more.is === "running" ? "Reading" : "Read"} ${site}`,
  input: { url: `https://${site}` },
  output: { url: `https://${site}`, title: site, text: "" },
  at: time,
  ...more,
});
const gmail = (action: string, label: string, time?: string, output = {}): Tool => ({
  tool: `gmail__GMAIL_${action}`,
  label,
  output: { successful: true, ...output },
  at: time,
});
const calendar = (action: string, label: string, time?: string): Tool => ({
  tool: `googlecalendar__GOOGLECALENDAR_${action}`,
  label,
  output: { successful: true },
  at: time,
});
/** A file that the agent made and gave the person. */
export const gave = (name: string, kb: number, time?: string): Tool => ({
  tool: "share_file",
  label: `Gave you ${name}`,
  input: { path: `/workspace/${name}` },
  output: { path: `/workspace/${name}`, name, size: kb * 1024, sha256: "0".repeat(64) },
  at: time,
});
export const wrote = (id: string, title: string, version: number, time?: string): Tool => ({
  tool: "document",
  label: `Wrote “${title}”`,
  input: { action: "write", title },
  output: { id, title, version },
  at: time,
});
/** A job as the agent begins it, with what it is told (`BRIEFS`), and what the hub says of it. */
const startsJob = (id: keyof typeof BRIEFS, title: string, more = {}): Tool => ({
  tool: "jobs",
  label: "Started a job",
  input: { action: "start", title, brief: BRIEFS[id], ...more },
  output: { id, title, state: "working" },
});
/** What each job is to do. */
const BRIEFS = {
  hotels:
    "Compare three hotels in Lisbon for the March trip, 12 to 14 March, near the office. Under €170 a night.",
  kiran: "Remind Kiran Stores about the invoice from 22 December, in your usual tone.",
  october: "Pack the October receipts by client, ready for the accountant.",
  flights: "Find a flight to Lisbon for 12 March, in the evening if possible.",
  office: "Find a day office in Pune for Tuesday. Six people, a projector, under ₹12,000.",
};

// ---- What waits for the person

/** A choice drawn as a ticket (`ticket` of a question's option). */
export type Ticket = {
  over?: string;
  big: string;
  under?: string;
  note?: string;
  price?: string;
  seat?: string;
};
type Choice = { label: string; description: string; ticket: Ticket };
/** As the hub's tool asks: eve gives back the label, and the tickets stay in the call's input. */
const question = (words: string, options: readonly Choice[]) => ({
  request: {
    kind: "question",
    prompt: words,
    options: options.map(({ label, description }) => ({ id: label, label, description })),
    allowFreeform: true,
    display: "select",
  } satisfies InteractionRequest,
  call: { tool: "ask_question", label: "Asking you", input: { question: words, options } },
});

const FREE = "You can cancel until this evening.";
export const TRAINS: readonly Choice[] = [
  {
    label: "Book the 08:10 for ₹1,240",
    description: FREE,
    ticket: {
      over: "Friday, 1 January",
      big: "08:10",
      under: "Mumbai 11:20",
      note: "3 h 10 min, direct",
      price: "₹1,240",
      seat: "Window",
    },
  },
  {
    label: "Book the 09:35 for ₹980",
    description: FREE,
    ticket: {
      over: "Friday, 1 January",
      big: "09:35",
      under: "Mumbai 13:20",
      note: "3 h 45 min, one change",
      price: "₹980",
      seat: "Aisle",
    },
  },
];
export const WHICH_TRAIN = "Which train to Mumbai?\nBoth leave on Friday morning.";
const TRAIN_ASKS = question(WHICH_TRAIN, TRAINS);
const ROOM_ASKS = question("Which room?", [
  {
    label: "Hold Deskhouse for Tuesday",
    description: "₹9,500. Free to cancel until Monday.",
    ticket: { big: "Deskhouse", under: "Koregaon Park, closest to you", price: "₹9,500" },
  },
  {
    label: "Hold Cutting Room for Tuesday",
    description: "₹11,200. Free to cancel until Monday.",
    ticket: { big: "Cutting Room", under: "Baner, lunch can be added", price: "₹11,200" },
  },
]);

export const LETTER = {
  to: "Kiran Stores",
  subject: "A quick note on your invoice",
  body: "Hello Kiran, I hope the new shop is going well. The invoice from 22 December is still open, so I am sending it again in case it was missed.\n\nIf it is already on its way, please ignore this. Thank you.",
};
/** As the hub asks about a mail: every argument in full, one to a line (`askWords`, agent/lib/apps.ts). */
export const LETTER_ASKS = [
  "Send an email?",
  `Recipient email: ${LETTER.to}`,
  `Subject: ${LETTER.subject}`,
  `Body: ${LETTER.body}`,
].join("\n");
const sendLetter = {
  tool: "gmail__GMAIL_SEND_EMAIL",
  label: "Send an email",
  input: { recipient_email: LETTER.to, subject: LETTER.subject, body: LETTER.body },
};

// ---- The chats

const HOTELS_ASKED = "Compare three hotels in Lisbon for the March trip. And what’s on today?";
const ON_THE_HOTELS =
  "I am on the hotels. Today you have the design review at 11:30, and you are free from 14:00 to 16:00.";
const PRIYA: Step[] = [
  { you: "When does Priya land?", at: "10:36" },
  { says: "At 18:40, terminal 2." },
];
const UNDER_170: Step[] = [
  { you: "Hotels under €170 please.", at: "10:35" },
  { says: "Passed on to the hotels job." },
];

/** The main chat on an ordinary morning. Its first turn asked for the job. */
export const talk = chat(
  [
    { you: HOTELS_ASKED, at: "10:31" },
    startsJob("hotels", "Three hotels in Lisbon"),
    { says: ON_THE_HOTELS },
    ...PRIYA,
  ],
  { from: "10:31" },
);

export const three = chat(
  [
    { you: HOTELS_ASKED, at: "10:31" },
    startsJob("hotels", "Three hotels in Lisbon"),
    { says: ON_THE_HOTELS },
    {
      you: "Also remind Kiran Stores, get October to the accountant, and find me a flight.",
      at: "10:34",
    },
    startsJob("kiran", "Remind Kiran Stores"),
    startsJob("october", "October for the accountant"),
    startsJob("flights", "Flights to Lisbon", { browser: true }),
    { says: "Mila writes to Kiran, Juno packs October, and I look at flights after the hotels." },
    ...UNDER_170,
    ...PRIYA,
  ],
  { from: "10:31" },
);

export const porto = chat(
  [
    ...UNDER_170,
    ...PRIYA,
    { you: "And what was the name of that place we ate at in Porto?", at: "10:38" },
    {
      says: "Taberna do Largo, on 3 October. You wrote that the fish was the best of the trip.",
    },
  ],
  { from: "10:35" },
);

const PRICES = {
  type: "bar",
  title: "Price for a night in March",
  unit: "€",
  x: ["Alma", "Rio", "Baixa House"],
  series: [
    { name: "Midweek", values: [140, 165, 128] },
    { name: "Weekend", values: [165, 190, 172] },
  ],
};
/** The hotels job has ended, and Mila's too. */
export const back = chat(
  [
    ...PRIYA,
    // The hub's own turn, with what the jobs found out.
    { you: null, at: "10:52" },
    {
      says: `Hotel Alma is the best of the three: quiet, €140 a night, and ten minutes from the office. Mila’s reminder to Kiran Stores went out too.\n\n\`\`\`chart\n${JSON.stringify(PRICES)}\n\`\`\``,
    },
  ],
  { from: "10:36" },
);

const TODAY: Step[] = [
  { you: "What’s on today?", at: "10:39" },
  { says: "The design review at 11:30. From 14:00 to 16:00 you are free." },
];
/** Before anything is handed on, and once Atlas has given Mila work. */
export const calm = chat(TODAY, { from: "10:39" });
export const REMIND = "Remind Kiran Stores about the invoice, please.";
export const hand = chat(
  [
    ...TODAY,
    { you: REMIND, at: "10:40" },
    startsJob("kiran", "Remind Kiran Stores"),
    { says: "That is one for Mila." },
  ],
  { from: "10:39" },
);
export const REMIND_AND_PACK =
  "Remind Kiran Stores about the invoice, and get October to the accountant.";
export const handTwo = chat(
  [
    { you: REMIND_AND_PACK, at: "10:40" },
    startsJob("kiran", "Remind Kiran Stores"),
    startsJob("october", "October for the accountant"),
    { says: "One for Mila, one for Juno." },
  ],
  { from: "10:40" },
);

export const morning = chat(
  [
    { you: "That is all for today. Thanks!", at: "2026-12-30T12:35:00.000Z" },
    { says: "Good night. Juno goes on with the receipts." },
    { you: null, at: "08:00" },
    { says: "Good morning, Riya. Two things need you, and the design review is at 11:30." },
    { you: null, at: "09:00" },
    { says: `${REMINDER} Call Ada about the lease` },
  ],
  { from: "2026-12-30T12:35:00.000Z" },
);

export const rooms = chat(
  [
    {
      you: "Find me a day office in Pune for Tuesday. Six people, a projector, under ₹12,000.",
      at: "09:12",
    },
    startsJob("office", "Day office for six"),
    { says: "On it. Two of the three so far have a room for six." },
    { you: "And lunch for six near it?", at: "09:14" },
    { says: "I look at that once you have picked a room." },
  ],
  { from: "09:12" },
);

const FIND_OFFICE =
  "Find me a day office in Pune for Tuesday. Six people, a projector, under ₹12,000.";
const OFFICE: Step[] = [
  { you: "Yes, for two cars.", at: "09:12" },
  searched("day office Pune, six people", "09:12"),
  read("deskhouse.example", "09:13"),
  read("cuttingroom.example", "09:13"),
  read("loftworks.example", "09:14"),
  {
    says: "## Two of the three have a room for six on Tuesday.\n\nBoth have a projector and parking for two. Deskhouse is the closest to you.",
  },
];
const PARKING: Step[] = [
  { you: FIND_OFFICE, at: "09:12" },
  { says: "I will look at three places near your office. Do you need parking?" },
];
const answered = (answer: string, time: string): Tool => ({
  ...ROOM_ASKS.call,
  asked: ROOM_ASKS.request,
  output: { status: "answered", answer },
  at: time,
});

/** Two rooms, and none is held yet. */
export const office = chat([...PARKING, ...OFFICE, answered("Not yet", "09:16")]);
/** The same while it asks. */
export const officeAsks = chat([
  ...PARKING,
  ...OFFICE,
  { asks: ROOM_ASKS.request, about: ROOM_ASKS.call, id: "hold" },
]);

/** The long message with four questions, in the box and then sent. */
export const LONG =
  "Before you hold anything, please check these four things with both places.\n\n1. Does the room fit six people with laptops, and is there a clear wall for the projector? Our screen is 1.6 m wide.\n2. Can we come in at eight to set up? The first guest arrives at nine.\n3. Can they bring lunch for six at one? Two of us are vegetarian, and one can’t have nuts.\n4. What does it cost if we stay until eight in the evening?\n\nThe floor plan shows how we sat last time. Tables in a U worked best, so please ask for that again.";
export const FILES = {
  photo: { name: "Room last time.jpg", type: "image/jpeg", size: 2.4 * 1024 * 1024 },
  layout: { name: "Table layout.jpg", type: "image/jpeg", size: 1.8 * 1024 * 1024 },
  plan: { name: "Floor plan.pdf", type: "application/pdf", size: 1.2 * 1024 * 1024 },
  list: {
    name: "Team list.xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: 12 * 1024,
  },
  lunch: { name: "Lunch wishes.pdf", type: "application/pdf", size: 40 * 1024 },
  film: { name: "Walkthrough.mov", type: "video/quicktime", size: 41 * 1024 * 1024 },
} as const;
/** One is booked. Files went both ways: hers with the first message, and two of Atlas's. */
export const officeDone = chat([
  { you: FIND_OFFICE, files: [FILES.list], at: "09:12" },
  gave("Three places compared.xlsx", 18, "09:12"),
  { says: "I will look at three places near your office. Do you need parking?" },
  ...OFFICE,
  answered("Hold Deskhouse for Tuesday", "09:20"),
  gave("Booking at Deskhouse.pdf", 84, "09:21"),
]);
export const officeSent = chat([
  ...PARKING,
  ...OFFICE,
  answered("Not yet", "09:16"),
  {
    you: LONG,
    files: [FILES.photo, FILES.layout, FILES.plan, FILES.list, FILES.lunch],
    at: "09:25",
  },
  {
    says: "I will ask both places these four things, and send them the floor plan. I will tell you here what they say.",
  },
]);

export const train = chat(
  [
    { you: "Book me a train to Mumbai on Friday morning.", at: "08:40" },
    searched("Pune to Mumbai, Friday morning", "08:40"),
    calendar("FIND_EVENT", "Checked your calendar for Friday", "08:41"),
    { says: "Two trains fit your morning." },
    { asks: TRAIN_ASKS.request, about: TRAIN_ASKS.call, id: "i2" },
  ],
  { from: "08:40" },
);

export const letter = chat(
  [
    { you: "Remind Kiran Stores about the invoice, please.", at: "10:40" },
    { says: "Mila wrote it, in your usual tone." },
    { asks: approval(LETTER_ASKS), about: sendLetter, id: "i1" },
  ],
  { from: "10:40" },
);
export const letterSent = chat(
  [
    { you: "Remind Kiran Stores about the invoice, please.", at: "10:40" },
    { says: "Mila wrote it, in your usual tone." },
    {
      ...sendLetter,
      label: "Sent an email",
      asked: approval(LETTER_ASKS),
      output: { successful: true },
      at: "10:47",
    },
    { says: "It is on its way. I will tell you when they answer." },
  ],
  { from: "10:40" },
);

export const mails = chat(
  [
    { you: "Anything important in my mail?", at: "10:51" },
    gmail("FETCH_EMAILS", "Read 17 new mails", "10:51"),
    { ...mac("mac_read", "Checked who they are from"), at: "10:51" },
    {
      says: "Three of 17 need you.\n\n- **Loft Works**, 10:42: they hold the corner room for you. Answer until noon.\n- **Kiran Stores**, 09:58: they ask for your bank details again.\n- **Asha**, 08:15: she needs your pick of the launch photos. Look by Friday.\n\n14 more can wait.",
    },
  ],
  { from: "10:51" },
);

const REVIEW = {
  event: "Design review",
  start: "2026-12-31T15:00:00+05:30",
  end: "2026-12-31T16:00:00+05:30",
};
const moveAsks = approval(
  "Update a calendar event?\nDesign review\nFrom 11:30 to 15:00, with Asha, one hour. Asha gets a mail.",
);
const MOVE: Step[] = [
  { you: "Move the design review to the afternoon, and tell Asha.", at: "10:58" },
  calendar("EVENTS_LIST", "Looked at your calendar for today", "10:58"),
  calendar("FREE_BUSY_QUERY", "Looked when Asha is free", "10:58"),
  { says: "15:00 works for both of you." },
];
const patchReview = {
  tool: "googlecalendar__GOOGLECALENDAR_PATCH_EVENT",
  label: "Update a calendar event",
  input: REVIEW,
};
export const move = chat([...MOVE, { asks: moveAsks, about: patchReview, id: "move" }], {
  from: "10:58",
});
export const moved = chat(
  [
    ...MOVE,
    { ...patchReview, label: "Moved the design review", asked: moveAsks, at: "11:02" },
    { says: "Done. Your morning is free from 10:15 now." },
  ],
  { from: "10:58" },
);

const UPLOAD = "curl -T October.zip https://inbox.ledgerly.example/riya";
export const command = chat(
  [
    { you: "Send October to our accountant.", at: "10:20" },
    {
      tool: "write_file",
      label: "Packed October by client",
      input: { path: "/workspace/October.zip" },
      at: "10:20",
    },
    { says: "It is packed. Their upload page takes one command." },
    {
      asks: approval(`Run this on your cloud computer?\n${UPLOAD}`),
      about: { tool: "bash", label: UPLOAD, input: { command: UPLOAD } },
      id: "upload",
    },
  ],
  { from: "10:20" },
);

export const lunch = chat(
  [
    { you: "Book lunch for six near Deskhouse on Tuesday.", at: "10:31" },
    {
      ...searched("lunch near Deskhouse, Koregaon Park", "10:31"),
      label: "Found Corner Café, two minutes from Deskhouse",
    },
    read("cornercafe.example", "10:32", {
      is: "failed",
      why: "The page took longer than 10 seconds.",
    }),
    {
      says: "Corner Café did not open. I tried three times in 40 seconds. Their site may be down. Nothing is booked.",
    },
  ],
  { from: "10:31" },
);

export const notes = chat(
  [
    {
      you: "Put my notes for the design review on one page.",
      files: [
        { name: "Monday call.pdf", type: "application/pdf", size: 90 * 1024 },
        { name: "Whiteboard.jpg", type: "image/jpeg", size: 2.1 * 1024 * 1024 },
        { name: "Open questions.pdf", type: "application/pdf", size: 24 * 1024 },
      ],
      at: "14:12",
    },
    { ...mac("mac_read", "Read your three notes"), at: "14:12" },
    gave("Design review notes.pdf", 62, "14:20"),
    { says: "Here they are. The two open questions are at the top." },
    { you: "Share it in #review on Slack too.", at: "14:22" },
    { says: "Slack signed you out, so I need you once." },
    {
      tool: "connect_app",
      label: "Checked Slack",
      input: { app: "slack" },
      output: { app: "slack", name: "Slack", state: "needs_reconnect" },
    },
  ],
  { from: "14:12", day: "2026-12-28" },
);

export const gift = chat(
  [
    { you: "A gift for Meera, please. She likes tea.", at: "17:50" },
    { says: "A tin from the hills, ₹900. Ordered, and it comes on Friday." },
    { you: "It came on time. Thanks!", at: "18:02" },
    { says: "Good to hear." },
  ],
  { from: "17:50", day: "2026-12-24" },
);
export const keyboard = chat(
  [
    { you: "Is there a quieter keyboard than mine?", at: "11:20" },
    { says: "Four compared: two are quieter, and none by much." },
    { you: "Then I keep mine.", at: "11:30" },
    { says: "Done. Nothing ordered." },
  ],
  { from: "11:20", day: "2026-12-18" },
);

// ---- The jobs' own chats

/** What a job was told as it began (`FROM_AGENT`, agent/lib/session-view.ts). */
const handed = (words: string) => `From the main agent:\n\n${words}`;
const running = (text: string, time?: string): Tool => ({
  ...mac("mac_page", text),
  is: "running",
  at: time,
});

export const hotelsJob = chat(
  [
    { you: handed(BRIEFS.hotels), at: "10:31" },
    searched("hotel Lisbon near Cais do Sodré", "10:32"),
    read("alma.example", "10:34"),
    read("rio.example", "10:39"),
    {
      says: "Alma and Rio have a room for both nights. Baixa House is full on the 13th, so I check if a move for one night makes sense.",
    },
    read("baixahouse.example", "10:39", { is: "running" }),
  ],
  { from: "10:31" },
);
/** The same job while its card in the main chat says what it does. */
export const hotelsPrices = chat(
  [{ you: handed(BRIEFS.hotels), at: "10:31" }, running("Reading prices, two of three", "10:34")],
  { from: "10:31" },
);
export const hotelsAsks = chat(
  [
    { you: handed(BRIEFS.hotels), at: "10:31" },
    {
      asks: approval(
        "Hold a room at Hotel Alma?\n12 to 14 March, €280. Free to cancel until 5 March.",
      ),
      about: { tool: "browser_act", label: "Hold a room" },
      id: "alma",
    },
  ],
  { from: "10:31" },
);
export const hotelsDone = chat(
  [
    { you: handed(BRIEFS.hotels), at: "10:31" },
    wrote("d1", "Three hotels in Lisbon", 2, "10:52"),
    { says: "Hotel Alma is the best of the three." },
  ],
  { from: "10:31" },
);
export const officeJob = chat(
  [
    { you: handed(BRIEFS.office), at: "09:12" },
    read("deskhouse.example", "09:13"),
    read("cuttingroom.example", "09:13"),
    running("Reading loftworks.example, page 3", "09:14"),
  ],
  { from: "09:12" },
);
export const octoberJob = chat(
  [{ you: handed(BRIEFS.october), at: "10:40" }, running("Packing 37 receipts", "10:41")],
  { from: "10:40" },
);
export const kiranJob = chat(
  [{ you: handed(BRIEFS.kiran), at: "10:40" }, running("Writing to Kiran Stores", "10:41")],
  { from: "10:40" },
);

/** Mila's chat with the reminder that waits. */
export const mila = chat(
  [
    { you: handed(BRIEFS.kiran), at: "08:58" },
    gmail("SEARCH_EMAILS", "Looked up invoice 1042", "08:58"),
    gmail("GET_THREAD", "Read your last four mails with Kiran Stores", "08:59"),
    gmail("CREATE_EMAIL_DRAFT", "Wrote the reminder", "09:00"),
    { says: "I kept your usual tone. Here is the reminder." },
    { asks: approval(LETTER_ASKS), about: sendLetter, id: "i1" },
  ],
  { from: "08:58" },
);

/** Juno sorts the receipts on the cloud computer. */
export const receipts = chat(
  [
    { you: handed("Sort the October receipts by client."), at: "08:51" },
    {
      tool: "bash",
      label: "Unpacked October receipts.zip",
      input: { command: 'unzip "October receipts.zip"' },
      output: { exitCode: 0 },
      at: "08:51",
    },
    {
      tool: "read_file",
      label: "Read 37 receipts",
      input: { path: "/workspace/Receipts" },
      at: "08:54",
    },
    {
      says: "I sort them by client, then by month. Two have no client, so I will ask you about those at the end.",
    },
    {
      tool: "bash",
      label: "Sorting them by client",
      input: { command: "sort-receipts --by client" },
      is: "running",
      at: "08:55",
    },
  ],
  { from: "08:51" },
);

/** What the main agent answers to anything written in the stand. */
export const answerTo = (words: string, first: number, now: string): Line[] =>
  chat([{ you: words, at: now }, { says: "On it." }], { from: now, first });
