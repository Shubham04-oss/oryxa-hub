// What each of the hub's emails says (docs/superpowers/specs/2027-01-01-letters-design.md, "The words"). Pure: facts
// in, a postcard out. An email says who, never what, as a notification does: others can read it too.
import type { Look, Postcard } from "#lib/email-html.ts";

/** An email before anybody draws or sends it. */
export type Letter = { subject: string; card: Postcard };

// biome-ignore lint/suspicious/noControlCharactersInRegex: a line break in a name would begin a header of its own
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const clean = (value: string) => value.replace(CONTROL, " ").trim();
const firstOf = (name: string) => clean(name).split(/\s+/)[0] ?? "";
/** The lines of an address that there is something for. */
const address = (...lines: string[]) => lines.filter(Boolean);

const clock = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    ...{ timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
  }).format(at);
const dayOf = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "long" }).format(at);
/** "today at 10:50" where they are, "on 1 January" once that day is over, and nothing where nobody knows. */
function when(at: Date, now: Date, zone: string | null): string {
  if (!zone) return "";
  const day = dayOf(at, zone);
  return day === dayOf(now, zone) ? `today at ${clock(at, zone)}` : `on ${day}`;
}

export function codeLetter({ to, code }: { to: string; code: string }): Letter {
  return {
    // Without the code: a subject shows on a locked phone.
    subject: "Your Oryxa sign-in code",
    card: {
      ...{ head: "Your sign-in code.", code, lead: "It works for 10 minutes." },
      text: "Enter it where you asked for it. We will never ask you for it.",
      print: "Did not ask for it? Ignore this: nobody gets in without the code.",
      ...{ to: address(clean(to)), stamps: ["oryxa"] },
    },
  };
}

export function invitationLetter(facts: {
  to: string;
  organization: string;
  /** Empty when nobody's name is known. */
  inviter: string;
  link: string;
  days: number;
}): Letter {
  const organization = clean(facts.organization) || "a team";
  const inviter = clean(facts.inviter);
  return {
    subject: `Join ${organization} on Oryxa`,
    card: {
      head: `${inviter ? `${inviter} invites you` : "You are invited"} to ${organization}.`,
      lead: "You get an agent of your own,",
      text: "linked to ours. It works for you alone, and asks before it changes anything.",
      button: {
        ...{ name: "Open the invitation", link: facts.link },
        beside: `It works for ${facts.days} day${facts.days === 1 ? "" : "s"}.`,
      },
      print: "Not expecting this? You can safely ignore it.",
      ...{ to: address(clean(facts.to), organization), stamps: ["atlas"], scene: "invite" },
    },
  };
}

export function welcomeLetter(facts: {
  /** Empty while they have given none. */
  name: string;
  organization: string;
  /** What their main agent is called. */
  agent: string;
  /** The web app's. */
  origin: string;
}): Letter {
  const name = firstOf(facts.name);
  return {
    subject: "Welcome to Oryxa",
    card: {
      head: name ? `Welcome, ${name}.` : "Welcome.",
      lead: `I am ${clean(facts.agent)}, your chief of staff.`,
      text: "Ask me for anything. I work for you alone, and ask before I change something.",
      button: { name: "Open Oryxa", link: `${facts.origin}/` },
      print: "Questions? Just reply, and a person answers.",
      ...{ to: address(name, clean(facts.organization)), stamps: ["atlas"], scene: "hello" },
    },
  };
}

type Newcomer = {
  /** Empty while they have given none. */
  name: string;
  organization: string;
  /** Where they turn off this one and any other like it. */
  off: string;
};

/** A hand for somebody who has never asked anything. */
export function startLetter(facts: Newcomer & { agent: string; origin: string }): Letter {
  return {
    subject: "Start with one thing",
    card: {
      ...{ head: "Start with one thing.", lead: "The first question is the hardest." },
      text: "So here is an easy one. Tell me what is on today, and I sort out what comes first.",
      button: { name: `Ask ${clean(facts.agent)}`, link: `${facts.origin}/` },
      ...{ print: "Stuck? Just reply, and a person answers.", off: facts.off },
      to: address(firstOf(facts.name), clean(facts.organization)),
      ...{ stamps: ["atlas"], scene: "start" },
    },
  };
}

/** From the one who makes it, a week on. */
export function weekLetter(facts: Newcomer): Letter {
  const name = firstOf(facts.name);
  const head = `How is it going${name && `, ${name}`}?`;
  return {
    subject: head,
    card: {
      ...{ head, lead: "You have had Oryxa for a week." },
      text: "What works for you, and what is missing? Just reply to this. I read every answer myself.",
      signed: { name: "Shubham", who: "I make Oryxa" },
      ...{ print: "Not now? That is fine.", off: facts.off },
      to: address(name, clean(facts.organization)),
      ...{ stamps: ["oryxa"], scene: "week" },
    },
  };
}

const HOUR_MS = 60 * 60_000;
const together = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");

/** What waits for a yes. It says "yes" of a question too, as the app's notifications do. */
export function waitingLetter(facts: {
  name: string;
  /** Who asks, each once. */
  agents: readonly { name: string; look: Look; main: boolean }[];
  /** When the oldest of them asked. */
  askedAt: Date;
  now: Date;
  zone: string | null;
  origin: string;
}): Letter {
  const { agents, askedAt, zone } = facts;
  const one = agents.length === 1;
  const head = `${together(agents.map(({ name }) => clean(name)))} ${one ? "needs" : "need"} your yes`;
  const hours = Math.floor((facts.now.getTime() - askedAt.getTime()) / HOUR_MS);
  const ago = hours < 2 ? "an hour ago" : `${hours} hours ago`;
  return {
    subject: head,
    card: {
      ...{ head: `${head}.`, lead: `${one ? "It" : "They"} asked you ${ago},` },
      text: `and ${one ? "goes" : "go"} on once you answer. What it is about stays in the app.`,
      button: { name: "Open Oryxa", link: `${facts.origin}/inbox` },
      print: "Too many of these? Turn them off in Settings, under Notifications.",
      to: address(firstOf(facts.name), zone ? `Asked at ${clock(askedAt, zone)}` : ""),
      // No more than two find room on the letter.
      stamps: agents
        .slice(0, 2)
        .map(({ look, main }) =>
          main ? (`waits-main-${look}` as const) : (`waits-${look}` as const),
        ),
      scene: "yes",
    },
  };
}

export type Place = "admin" | "member" | "owner" | "handed-over" | "removed";

export function placeLetter(facts: {
  name: string;
  organization: string;
  place: Place;
  /** Who did it, as the team calls them; empty when they have no name. */
  by: string;
  at: Date;
  now: Date;
  zone: string | null;
  origin: string;
}): Letter {
  const team = clean(facts.organization) || "your team";
  const by = clean(facts.by);
  const who = by || "An owner";
  const then = when(facts.at, facts.now, facts.zone);
  const to = address(firstOf(facts.name), clean(facts.organization));
  const card = (
    head: string,
    did: string,
    now: string,
    scene: "admin" | "member" | "owner",
  ): Postcard => ({
    ...{ head: `${head}.`, lead: then ? did : `${did}.`, scene },
    text: then ? `${then}. ${now}` : now,
    button: {
      name: scene === "owner" ? "Open Organization" : "Open Team",
      link: `${facts.origin}/settings?tab=${scene === "owner" ? "org" : "team"}`,
    },
    ...{ print: `Not expected? Ask ${by || "an owner"}.`, to, stamps: ["oryxa"] },
  });
  switch (facts.place) {
    case "admin":
      return {
        subject: `You are an admin of ${team} now`,
        card: card(
          "You are an admin now",
          `${who} made you an admin of ${team}`,
          "You can invite people and remove members.",
          "admin",
        ),
      };
    case "member":
      return {
        subject: `You are a member of ${team} now`,
        card: card(
          "You are a member now",
          `${who} changed your role in ${team}`,
          "Owners and admins invite and remove people.",
          "member",
        ),
      };
    case "owner":
    case "handed-over": {
      const did =
        facts.place === "owner" ? `${who} made you its owner` : `${who} handed it over to you`;
      const head = `You own ${team} now`;
      return { subject: head, card: card(head, did, "You can change everything in it.", "owner") };
    }
    // Nothing to open, and nobody named: the app does not say who it was either.
    case "removed": {
      const head = `You are no longer in ${team}`;
      return {
        subject: head,
        card: {
          ...{ head: `${head}.`, to, stamps: ["oryxa"] },
          lead: `Your agents there stopped${then && ` ${then}`},`,
          text: "and you can’t sign in to it any more.",
          print: "Ask its admin if that is a mistake.",
        },
      };
    }
  }
}
