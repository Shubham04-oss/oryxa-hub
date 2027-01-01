// What each of the hub's emails says (docs/superpowers/specs/2027-01-01-emails-design.md, "The words"). Pure: facts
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
/** " today at 10:50" where they are, " on 1 January" once that day is over, and nothing where nobody knows. */
function when(at: Date, now: Date, zone: string | null): string {
  if (!zone) return "";
  const day = dayOf(at, zone);
  return day === dayOf(now, zone) ? ` today at ${clock(at, zone)}` : ` on ${day}`;
}

export function codeLetter({ to, code }: { to: string; code: string }): Letter {
  return {
    // Without the code: a subject shows on a locked phone.
    subject: "Your Oryxa sign-in code",
    card: {
      ...{ head: "Your sign-in code", code },
      text: "Enter it where you asked for it. It works for 10 minutes. We will never ask you for it.",
      print: "If you did not ask for it, ignore this email: nobody gets in without the code.",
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
      head: `${inviter ? `${inviter} invites you` : "You are invited"} to ${organization}`,
      text: "You get an agent of your own, linked to ours. It works for you alone, and asks before it changes anything.",
      ...(inviter && { signed: inviter }),
      button: {
        ...{ name: "Open the invitation", link: facts.link },
        beside: `It works for ${facts.days} day${facts.days === 1 ? "" : "s"}.`,
      },
      print: "If you were not expecting this invitation, you can safely ignore this email.",
      ...{ to: address(clean(facts.to), organization), stamps: ["atlas"] },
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
      head: name ? `Welcome, ${name}` : "Welcome",
      text: `I am ${clean(facts.agent)}, your chief of staff. Ask me for anything. I work for you alone, and ask before I change something.`,
      ask: "What needs me today?",
      button: { name: "Open Oryxa", link: `${facts.origin}/` },
      ...{ to: address(name, clean(facts.organization)), stamps: ["atlas"] },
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
      head,
      text: `${one ? "It" : "They"} asked you ${ago}, and ${one ? "goes" : "go"} on once you answer. What it is about stays in the app.`,
      button: { name: "Open Oryxa", link: `${facts.origin}/inbox` },
      print: "Too many of these? Turn them off in Settings, under Notifications.",
      to: address(firstOf(facts.name), zone ? `Asked at ${clock(askedAt, zone)}` : ""),
      // No more than two find room on the card.
      stamps: agents
        .slice(0, 2)
        .map(({ look, main }) =>
          main ? (`waits-main-${look}` as const) : (`waits-${look}` as const),
        ),
      waits: true,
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
  const card = (head: string, text: string, tab: "team" | "org"): Postcard => ({
    ...{ head, text, ...(by && { signed: by }) },
    button: {
      name: tab === "team" ? "Open Team" : "Open Organization",
      link: `${facts.origin}/settings?tab=${tab}`,
    },
    ...{ print: `Not expected? Ask ${by || "an owner"}.`, to, stamps: ["oryxa"] },
  });
  switch (facts.place) {
    case "admin":
      return {
        subject: `You are an admin of ${team} now`,
        card: card(
          "You are an admin now",
          `${who} made you an admin of ${team}${then}. You can invite people and remove members.`,
          "team",
        ),
      };
    case "member":
      return {
        subject: `You are a member of ${team} now`,
        card: card(
          "You are a member now",
          `${who} changed your role in ${team}${then}. Owners and admins invite and remove people.`,
          "team",
        ),
      };
    case "owner":
    case "handed-over": {
      const did =
        facts.place === "owner" ? `${who} made you its owner` : `${who} handed it over to you`;
      const head = `You own ${team} now`;
      return {
        subject: head,
        card: card(head, `${did}${then}. You can change everything in it.`, "org"),
      };
    }
    // Nothing to open, and nobody named: the app does not say who it was either.
    case "removed": {
      const head = `You are no longer in ${team}`;
      return {
        subject: head,
        card: {
          ...{ head, to, stamps: ["oryxa"] },
          text: `Your agents there stopped${then}, and you can’t sign in to it any more.`,
          print: "Ask its admin if that is a mistake.",
        },
      };
    }
  }
}
