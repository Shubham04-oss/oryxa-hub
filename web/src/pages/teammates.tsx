// The people in the person's team and those who are invited: their faces, a sentence about the picked one
// over the box that writes to them, and on the right what they ask, what is shared with them and who they
// are. Where the organization has no shared chats, there is nothing to write to: the box invites one more.
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { mainCharacter, useAgents } from "../agents.tsx";
import { useSession } from "../auth.tsx";
import { isAdminRole, isCode } from "../data/auth.ts";
import { useTimeZone } from "../data/frame.ts";
import { awayOf, datesIn, timeIn } from "../data/settings.ts";
import {
  type OpenShared,
  readShared,
  type SharedChat,
  type SharedMessage,
  type Standing,
} from "../data/shared.ts";
import {
  type InviteRole,
  listInvitations,
  resendInvitation,
  revokeInvitation,
  type TeamAgentState,
  type TeamInvitation,
  type TeamMember,
} from "../data/team.ts";
import { BesideSheet, Desk, DeskHead } from "../desk.tsx";
import { useNow } from "../now.ts";
import { useFocusKept, usePlan } from "../panel.tsx";
import { Post } from "../parts/cards.tsx";
import { Segments } from "../parts/controls.tsx";
import { Drawing, type DrawingName } from "../parts/drawing.tsx";
import { agentOf, Face } from "../parts/people.tsx";
import { Stamp, StampPlace } from "../parts/stamp.tsx";
import { say } from "../parts/toast.tsx";
import { iconOf, Pile, type PileCard } from "../pile.tsx";
import { oneAtATime, useShared } from "../shared.tsx";
import { LET_IT, lastOf, useAskOwn, useStanding } from "../shared-agent.tsx";
import { type AgentState, Button, Icon, useLoad, Wrong } from "../ui.tsx";
import { useUnsent } from "../unsent.ts";
import { Sentence, toWords, type Who, WhoRow, type Word } from "../who.tsx";
import { inWords, isEmail, quoted, short, upper } from "../words.ts";
import { ToInvite, ToMate, useInviting } from "../write-to.tsx";
import { ROLE_LABELS } from "./team.tsx";

const DAY = 86_400_000;

/** What one is called by the address they are invited with: "maya@example.com" is Maya. */
export const nameIn = (email: string) => upper(email.split("@")[0].split(/[._+-]/)[0] || email);

/** The person's first name alone, for plain-word agent state ("Waiting for Asha"). */
const firstNameOf = (mate: Pick<TeamMember, "displayName" | "email">): string =>
  mate.displayName.trim().split(/\s+/)[0] || (mate.email ? nameIn(mate.email) : "them");

/** Plain-word state of a teammate's main agent. */
export function agentStateWords(state: TeamAgentState, firstName: string): string {
  return {
    off: "Off",
    waiting: `Waiting for ${firstName}`,
    working: "Working",
    ready: "Ready",
  }[state];
}

/** Mascot pose on a postage stamp for a teammate's main agent. */
export const agentPose = (state: TeamAgentState): AgentState =>
  ({ off: "Off", waiting: "Needs you", working: "Working", ready: "Idle" })[state] as AgentState;

/** The first of their names; all of them where two have the same, and the address of one who gave none. */
export function namesOf(team: readonly TeamMember[]): ReadonlyMap<string, string> {
  const first = (mate: TeamMember) =>
    mate.displayName.trim().split(/\s+/)[0] || (mate.email ? nameIn(mate.email) : "Unnamed");
  const all = team.map(first);
  return new Map(
    team.map((mate, i) => [
      mate.id,
      all.filter((name) => name === all[i]).length > 1 ? mate.displayName.trim() || all[i] : all[i],
    ]),
  );
}

/** "The invitation works for five more days." */
export function worksFor({ expiresAt }: Pick<TeamInvitation, "expiresAt">, now: number): string {
  const left = Date.parse(expiresAt) - now;
  if (left <= 0) return "The invitation has run out.";
  // One that was sent a moment ago still has its seven.
  const days = Math.floor(left / DAY + 0.05);
  if (!days) return "The invitation works for less than a day.";
  return `The invitation works for ${inWords(days)} more day${days > 1 ? "s" : ""}.`;
}

/** What a teammate asks the person's agent in a shared chat, and how far that is. */
type Asked = {
  open: OpenShared;
  message: SharedMessage;
  /** Unset while the agent has not been let. */
  state?: "working" | "asks" | "draft";
  conversation?: string;
};

/** `id` is whose page it is, and `isNew` that the card to add one is open. */
export function TeammatesPage(props: { id?: string; isNew?: boolean }) {
  const { id } = props;
  const { team, person, faces, on, openOf, askedBy } = useShared();
  const session = useSession();
  const { reachable } = useNow();
  const { all: agents } = useAgents();
  const navigate = useNavigate();
  const zone = useTimeZone();
  const main = agents?.find((agent) => agent.main);
  const canInvite = isAdminRole(session.person?.role ?? "member");
  // A member who comes by its address is shown the page alone.
  const isNew = props.isNew && canInvite;
  const [invited, , setInvited] = useLoad(async () => (canInvite ? listInvitations() : []));
  const guests = invited.state === "ready" ? invited.data : [];

  // As on the page of agents: the cards are out for one that the address names, but for one just invited.
  const isNarrow = !!usePlan()?.desk?.one;
  const fresh = useRef(new Map<string, "sent" | "again">());
  const starts = (id?: string) => ({
    ...{ of: id, out: !!id && !isNarrow && !fresh.current.has(id), at: "" },
    ...{ whom: "mate" as "mate" | "agent" },
  });
  const [cards, setCards] = useState(() => starts(id));
  if (cards.of !== id) setCards(starts(id));
  const { out } = cards;
  const kept = useFocusKept(toWords);
  const [putOff, setPutOff] = useState<readonly string[]>([]);

  const names = useMemo(() => namesOf(team ?? []), [team]);
  const mates = (team ?? [])
    .filter((mate) => mate.id !== person)
    .toSorted((a, b) => a.joinedAt.localeCompare(b.joinedAt));
  // The newest last, where it comes in.
  const waiting = guests.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  const guest = waiting.find((one) => one.id === id);
  // One that the address names may be on its way still, as an invitation is.
  const isComing = !!id && (!team || invited.state === "loading");
  const mate = guest
    ? undefined
    : (mates.find((one) => one.id === id) ?? (isComing ? undefined : mates[0]));
  const nobody = !!team && !mates.length && !waiting.length;
  const picked = guest ?? mate ?? waiting[0];
  const shown = guest ?? (mate ? undefined : waiting[0]);
  const { shares, isRead } = useWith(on ? mate?.id : undefined);
  const asked = useAskedBy(mate && openOf(askedBy(mate.id) ?? ""), mate?.id, putOff);

  const show = (out: boolean) => setCards({ ...cards, of: id, out, at: "" });
  const goTo = (next: string): void =>
    void navigate({ to: "/teammates/$id", params: { id: next }, replace: !!id });
  const invite = (on: boolean) =>
    void navigate({ to: "/teammates", search: on ? { new: true } : {} });
  const onInvited = (one: TeamInvitation) => {
    fresh.current.set(one.id, "sent");
    setInvited((all) => [...all.filter(({ id }) => id !== one.id), one]);
    goTo(one.id);
  };
  const again = (one: TeamInvitation): Promise<void> =>
    resendInvitation(one.id).then(
      ({ invitation, emailed }) => {
        fresh.current.set(one.id, "again");
        setInvited((all) => all.map((was) => (was.id === one.id ? invitation : was)));
        say(emailed ? `Sent to ${one.email} again` : "The email did not go. Try again.");
      },
      (error) =>
        say(
          isCode(error, "slow_down")
            ? "Too many invitations at once. Try again later."
            : "Could not send it again. Try again.",
        ),
    );
  const takeBack = (one: TeamInvitation) => {
    const gone = () => {
      setInvited((all) => all.filter(({ id }) => id !== one.id));
      if (one.id === id) void navigate({ to: "/teammates", replace: true });
    };
    revokeInvitation(one.id).then(
      () => {
        gone();
        say(`The link that ${one.email} got no longer works`);
      },
      (error) => {
        if (isCode(error, "invitation_not_found")) return gone();
        say(
          isCode(error, "invitation_already_accepted")
            ? `${nameIn(one.email)} has joined already.`
            : "Could not take it back. Try again.",
        );
      },
    );
  };

  const name = mate ? (names.get(mate.id) ?? "") : shown ? nameIn(shown.email) : "";
  const now = Date.now();
  const dates = datesIn(zone, now);
  const isMine = shown?.invitedBy === person;
  const sender = shown && (isMine ? "You" : (names.get(shown.invitedBy) ?? "Somebody"));
  const mainName = main?.name ?? "your agent";
  const face = (
    <Face name={session.person ? (faces.get(person)?.name ?? "You") : "You"} tone={0} size={52} />
  );
  const row: Who[] = [
    ...mates.map((one) => ({
      ...{ id: one.id, name: names.get(one.id) ?? "" },
      picture: <Face name={names.get(one.id) ?? ""} tone={faces.get(one.id)?.tone} size={52} />,
    })),
    ...waiting.map((one) => ({
      ...{ id: one.id, name: nameIn(one.email) },
      picture: <Face name={nameIn(one.email)} size={52} open />,
      items: [
        {
          id: "again",
          name: "Send it again",
          icon: "mail" as const,
          onPick: (): void => void again(one),
        },
        {
          ...{ id: "back", name: "Take it back", icon: "bin" as const, ruleAbove: true },
          onPick: () => takeBack(one),
        },
      ],
    })),
  ];
  const onCards = () => show(!out);
  const wordsNow = (): Word[] => {
    const both = (loud: string, quiet: string): Word[] => [
      { says: `${loud} ` },
      { says: quiet, quiet: true },
    ];
    if (isNew) return both("Invite someone.", "They get an agent of their own, linked to yours.");
    if (!team && !reachable)
      return both("Your team is out of reach.", "This page has them as soon as the hub answers.");
    if (nobody)
      return both(
        "It is just you here.",
        canInvite
          ? "A teammate gets an agent of their own, linked to yours."
          : "An owner or an admin can invite the others.",
      );
    if (shown) {
      const isFresh = fresh.current.get(shown.id) === "sent";
      return [
        { says: short(name), onPick: onCards },
        ...both(
          " has not joined yet.",
          isFresh ? "You invited them just now." : worksFor(shown, now),
        ),
      ];
    }
    if (!mate) return [];
    const facts = { name, mate, main: mainName, asked, chats: shares, on, zone, now, onCards };
    return aboutMate(facts);
  };
  const both = shares.find(({ people }) => people.length === 2);
  const toInvite = canInvite && !!team && (
    <ToInvite
      hint={nobody ? "Their work email" : "Somebody else’s work email"}
      onInvited={onInvited}
      onShow={goTo}
    />
  );
  return (
    <>
      <Desk
        head={
          <DeskHead
            title="Teammates"
            acts={
              canInvite && (
                <button type="button" className="desk-act" onClick={() => invite(true)}>
                  <Icon name="plus" size={14} pen={2} />
                  Invite
                </button>
              )
            }
          />
        }
        beside={
          isNew
            ? {
                ...{ label: "Invite a teammate", faces: true, beside: "sheet" },
                children: (
                  <BesideSheet>
                    <div {...kept}>
                      <Invite onClose={() => invite(false)} onInvited={onInvited} onShow={goTo} />
                    </div>
                  </BesideSheet>
                ),
              }
            : undefined
        }
      >
        {(row.length > 0 || nobody) && (
          <WhoRow
            all={nobody ? [{ id: "you", name: "You", picture: face }] : row}
            picked={nobody ? "you" : picked?.id}
            // The same one again puts their cards away.
            onPick={(next) => {
              if (nobody) return;
              if (next === picked?.id && !isNew) show(!out);
              else goTo(next);
            }}
            add={
              nobody && canInvite
                ? {
                    ...{ id: "invite", name: "Invite", onPick: () => invite(true) },
                    picture: (
                      <span className="who-seat">
                        <Icon name="plus" size={16} pen={2} />
                      </span>
                    ),
                  }
                : undefined
            }
            rest={(more) => <span className="who-seat">{more}</span>}
          />
        )}
        <Sentence words={wordsNow()} />
      </Desk>
      {mate && on && !shown ? (
        <ToMate
          key={mate.id}
          mate={{ id: mate.id, name }}
          chat={both?.chat.id ?? (isRead ? null : undefined)}
          whom={cards.whom}
          onWhom={(whom) => setCards({ ...cards, whom })}
        />
      ) : (
        toInvite
      )}
      {!isNew && mate && !shown && (
        <MateCards
          {...{ mate, name, asked, chats: shares, out, at: cards.at, zone, now }}
          onAt={(at) => setCards({ ...cards, at })}
          onHide={() => show(false)}
          onPutOff={(which) => setPutOff((had) => [...had, which])}
          onAsk={on ? () => setCards({ ...cards, out: false, whom: "agent" }) : undefined}
        />
      )}
      {!isNew && shown && (
        <Pile
          label={`About ${name}`}
          out={out}
          at={0}
          onAt={() => {}}
          onHide={() => show(false)}
          cards={[
            {
              ...{ id: "invitation", ...drawn("mail") },
              from:
                fresh.current.get(shown.id) === "again"
                  ? "Sent again just now"
                  : fresh.current.get(shown.id) === "sent"
                    ? "Sent just now"
                    : isMine
                      ? `Sent on ${dates.long(Date.parse(shown.createdAt))}`
                      : `From ${sender}, ${dates.long(Date.parse(shown.createdAt))}`,
              title: `${isMine ? "Your" : "An"} invitation${shown.role === "admin" ? ", as an admin" : ""}`,
              line: <span className="pile-address selectable cut">{shown.email}</span>,
              acts: (
                <>
                  <Button kind="quiet" size={34} onClick={() => void again(shown)}>
                    Send it again
                  </Button>
                  <Button kind="quiet" size={34} onClick={() => takeBack(shown)}>
                    Take it back
                  </Button>
                </>
              ),
            },
          ]}
        />
      )}
    </>
  );
}

const drawn = (name: DrawingName) =>
  iconOf((size, pen) => <Drawing name={name} size={size} pen={(pen * 4) / 3} plain />);

/**
 * The chats that this teammate is in too, the newest first.
 * ponytail: ten at most, as each is read whole.
 */
function useWith(mate: string | undefined): {
  shares: readonly OpenShared[];
  /** All of them were looked at, so that this is what there is. */
  isRead: boolean;
} {
  const { chats, openOf, know, listen } = useShared();
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  // An older hub does not say who is in one: then it is among the newest, or it is not found.
  const isIn = ({ people }: SharedChat) => !people || people.some(({ id }) => id === mate);
  const recent =
    chats
      ?.filter(isIn)
      .slice(0, 10)
      .map(({ id }) => id) ?? [];
  const which = mate ? recent.join(" ") : "";
  useEffect(() => {
    if (!which) return;
    const stops = which.split(" ").map((id) => {
      let had: OpenShared | undefined;
      const read = oneAtATime(async () => {
        try {
          had = await readShared(id, had);
          know(had);
        } finally {
          setSeen((ids) => (ids.has(id) ? ids : new Set([...ids, id])));
        }
      });
      read();
      return listen(id, read);
    });
    return () => {
      for (const stop of stops) stop();
    };
  }, [which, know, listen]);
  const shares = recent.flatMap((id) => {
    const open = openOf(id);
    return mate && open?.people.some((one) => one.id === mate) ? [open] : [];
  });
  return { shares, isRead: !!chats && recent.every((id) => seen.has(id)) };
}

/** What this teammate waits for from the person's agent in that chat, unless the person put it off. */
function useAskedBy(
  open: OpenShared | undefined,
  mate: string | undefined,
  putOff: readonly string[],
): Asked | undefined {
  const { person } = useShared();
  const { chat, messages = [] } = open ?? {};
  const [standing] = useStanding(chat?.id ?? "", !!chat?.agent);
  const since = lastOf(messages).get(person) ?? 0;
  const message = messages.findLast(
    (one) => one.person === mate && one.asks?.id === person && one.n > since,
  );
  if (!open || !message || putOff.includes(`${open.chat.id} ${message.n}`)) return undefined;
  // Not known yet whether their agent is on it already.
  if (open.chat.agent && !standing) return undefined;
  const { state, heard, conversation }: Partial<Standing> = standing ?? {};
  const isOn = (state === "working" || state === "asks" || state === "draft") && !!heard;
  return { open, message, ...(isOn && heard >= message.n && { state, conversation }) };
}

/**
 * The sentence about a teammate: what they ask, else until when they are away, else how they stand in what is
 * shared, else who they are.
 */
export function aboutMate(facts: {
  name: string;
  mate: TeamMember;
  /** What the person's own agent is called. */
  main: string;
  asked?: Asked;
  chats: readonly OpenShared[];
  /** The organization has chats that people share. */
  on: boolean;
  zone?: string;
  now: number;
  onCards(): void;
}): Word[] {
  const { name, mate, main, asked, chats, on, zone, now } = facts;
  const it: Word = { says: short(name), onPick: facts.onCards };
  const quiet = (says: string): Word => ({ says, quiet: true });
  if (asked)
    return [
      it,
      { says: ` asks: ${quoted(asked.message.text, 60)} ` },
      quiet(
        {
          "": `${upper(main)} can answer, and you see it first.`,
          working: `${upper(main)} works on it, and you see it first.`,
          asks: `${upper(main)} needs you for that.`,
          draft: `${upper(main)} has an answer, which only you see until you send it.`,
        }[asked.state ?? ""],
      ),
    ];
  const away = awayOf(mate, zone, now);
  // It answers on their press alone, which can wait as long as they are away.
  if (on && away)
    return [
      it,
      { says: ` is away ${away}. ` },
      quiet("Their agent can answer for them, once they let it."),
    ];
  const [chat] = chats;
  if (on && chat) {
    const isHere = chats.some(({ people }) => people.some((one) => one.id === mate.id && one.here));
    const what = chats.length === 1 ? quoted(chat.chat.title) : `${inWords(chats.length)} chats`;
    return [it, { says: isHere ? " is here. " : " is away. " }, quiet(`You share ${what}.`)];
  }
  const theirs = mate.timeZone ? timeIn(mate.timeZone, now) : "";
  const isElsewhere = !!theirs && theirs !== timeIn(zone ?? "", now);
  return [
    it,
    { says: away ? ` is away ${away}. ` : " is on your team. " },
    quiet(
      isElsewhere
        ? `It is ${theirs} there now.`
        : on
          ? "What you write to them begins a chat that you share."
          : `They joined on ${datesIn(zone, now).long(Date.parse(mate.joinedAt))}.`,
    ),
  ];
}

/** Has the person's agent answer: it starts on this press alone, in private. */
function LetIt({ asked }: { asked: Asked }) {
  const { chat } = asked.open;
  const ask = useAskOwn(chat);
  const [standing] = useStanding(chat.id, !!chat.agent);
  const [busy, setBusy] = useState(false);
  // One that stopped is on its way no more, though the hub may take it for not heard.
  const heard = standing?.state === "stopped" ? Number.POSITIVE_INFINITY : (standing?.heard ?? 0);
  return (
    <Button
      kind="do"
      size={34}
      waiting={busy}
      onClick={() => {
        setBusy(true);
        ask(LET_IT, { upTo: asked.message.n, heard }).catch(() => {
          setBusy(false);
          say("Could not reach your agent. Try again.");
        });
      }}
    >
      Let it answer
    </Button>
  );
}

function MateCards(props: {
  mate: TeamMember;
  name: string;
  asked?: Asked;
  chats: readonly OpenShared[];
  out: boolean;
  at: string;
  zone?: string;
  now: number;
  onAt(id: string): void;
  onHide(): void;
  onPutOff(which: string): void;
  /** Has the box write to their agent; unset where nothing can be shared with them. */
  onAsk?(): void;
}) {
  const { mate, name, asked, chats, zone, now, onAsk } = props;
  const { person, faces } = useShared();
  const canManage = isAdminRole(useSession().person?.role ?? "member");
  const navigate = useNavigate();
  const tone = faces.get(mate.id)?.tone;
  const dates = datesIn(zone, now);
  const goTo = (to: "/shared/$id" | "/chat/$id", id: string) =>
    void navigate({ to, params: { id } });
  const button = (says: string, onClick: () => void, kind: "do" | "quiet" = "quiet") => (
    <Button kind={kind} size={34} onClick={onClick}>
      {says}
    </Button>
  );
  const mateStamp = mate.agent
    ? { character: mainCharacter(mate.agent.look), main: false }
    : agentOf(tone);
  const matePose = mate.agent ? agentPose(mate.agent.state) : undefined;
  const agentLine =
    mate.agent && `${mate.agent.name} · ${agentStateWords(mate.agent.state, firstNameOf(mate))}`;
  const theirs = {
    small: <Face name={name} tone={tone} size={32} />,
    large: <Face name={name} tone={tone} size={62} agent={mateStamp} agentState={matePose} />,
  };
  const words = (text: string) => text.replace(/\s+/g, " ").trim();
  const when = (iso: string) => {
    const at = Date.parse(iso);
    return dates.day(at) === dates.day(now) ? dates.time(at) : dates.day(at);
  };

  const askCard = ({ open, message, state, conversation }: Asked): PileCard => ({
    ...{ id: "asks", from: `${name} asks`, title: words(message.text), ...theirs },
    open: state === "working" ? "goes on" : "waits",
    acts:
      state === "draft" ? (
        button("Read the answer", () => goTo("/shared/$id", open.chat.id), "do")
      ) : state && conversation ? (
        button(
          state === "asks" ? "Answer your agent" : "See it work",
          () => goTo("/chat/$id", conversation),
          "do",
        )
      ) : (
        <>
          <LetIt asked={{ open, message }} />
          {button("Not now", () => props.onPutOff(`${open.chat.id} ${message.n}`))}
        </>
      ),
  });
  const chatCard = ({ chat, people, messages }: OpenShared): PileCard => {
    const others = people.filter(({ id }) => id !== person && id !== mate.id);
    const last = messages.at(-1);
    const list = new Intl.ListFormat("en").format(
      others.map(({ id, name }) => faces.get(id)?.name || name || "Unnamed"),
    );
    return {
      ...{ id: chat.id, from: "You share a chat", title: chat.title, ...drawn("chat") },
      line: [others.length ? `With ${list}` : "Only you two", last && `last at ${when(last.at)}`]
        .filter(Boolean)
        .join(", "),
      acts: button("Open", () => goTo("/shared/$id", chat.id)),
    };
  };
  // The newest that they said, or their agent did, and that is not the question over it.
  const said = chats
    .flatMap(({ chat, messages }) => messages.map((message) => ({ chat, message })))
    .filter(({ message }) => message.person === mate.id && message !== asked?.message)
    .toSorted((a, b) => a.message.at.localeCompare(b.message.at))
    .at(-1);
  const saidCard = said && {
    id: "said",
    from: said.message.byAgent
      ? `${name}’s agent told you`
      : `${name} wrote, ${when(said.message.at)}`,
    title: words(said.message.text),
    ...(said.message.byAgent
      ? {
          small: <Stamp agent={mateStamp} size="xs" state={matePose} />,
          large: <Stamp agent={mateStamp} size="m" state={matePose} />,
        }
      : theirs),
    acts: button("Open", () => goTo("/shared/$id", said.chat.id)),
  };
  const awayCard: PileCard | undefined =
    onAsk && awayOf(mate, zone, now)
      ? {
          ...{ id: "away", from: `While ${name} is away`, title: `Ask ${name}’s agent` },
          line: `It answers for ${name}, once ${name} lets it`,
          small: <Stamp agent={mateStamp} size="xs" state={matePose} />,
          large: <Stamp agent={mateStamp} size="m" state={matePose} />,
          acts: button("Write to it", onAsk, "do"),
        }
      : undefined;
  const joined = dates.long(Date.parse(mate.joinedAt));
  const card: PileCard = {
    ...{ id: "mate", ...drawn("person"), title: mate.title.trim() || ROLE_LABELS[mate.role] },
    from: mate.title.trim() ? `${ROLE_LABELS[mate.role]}, since ${joined}` : `Since ${joined}`,
    line:
      mate.email || agentLine ? (
        <>
          {mate.email && <span className="pile-address selectable cut">{mate.email}</span>}
          {agentLine && <span className="pile-address cut">{agentLine}</span>}
        </>
      ) : undefined,
    acts: (
      <>
        {mate.email &&
          button("Copy address", () =>
            navigator.clipboard.writeText(mate.email ?? "").then(
              () => say("Copied"),
              () => say("Could not copy it."),
            ),
          )}
        {canManage &&
          button("Manage", () => void navigate({ to: "/settings", search: { tab: "team" } }))}
      </>
    ),
  };
  const shares = chats.slice(0, 3).map(chatCard);
  const last = [...(awayCard ? [awayCard] : []), card];
  const cards = asked
    ? [askCard(asked), ...shares, ...(saidCard ? [saidCard] : []), ...last]
    : [...(saidCard ? [saidCard] : []), ...shares, ...last];
  return (
    <Pile
      label={`About ${name}`}
      cards={cards}
      out={props.out}
      at={Math.max(
        0,
        cards.findIndex(({ id }) => id === props.at),
      )}
      onAt={(at) => props.onAt(cards[at].id)}
      onHide={props.onHide}
    />
  );
}

/** The card that asks somebody to come. */
function Invite(props: {
  onClose: () => void;
  onInvited: (invitation: TeamInvitation) => void;
  onShow: (id: string) => void;
}) {
  const { person } = useSession();
  const navigate = useNavigate();
  const [{ email, role }, put, drop] = useUnsent<{ email: string; role: InviteRole }>(
    `${person?.id} invites`,
    () => ({ email: "", role: "member" }),
  );
  const { invite, busy, failed, forget } = useInviting((invitation) => {
    drop();
    props.onInvited(invitation);
  });
  const { to } = failed ?? {};
  const isReady = isEmail(email);
  return (
    <Post open raised as="section" className="fill">
      <form
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          // Only an owner makes an admin.
          invite(email, person?.role === "owner" ? role : undefined);
        }}
        onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && props.onClose()}
      >
        <div className="fill-top">
          <div>
            <p className="cut">{`To join ${person?.organizationName ?? "your team"}`}</p>
            <input
              className="fill-email"
              type="email"
              aria-label="Their work email"
              placeholder="Their work email"
              // biome-ignore lint/a11y/noAutofocus: the one thing to write on the card that they asked for.
              autoFocus
              autoComplete="off"
              value={email}
              onChange={(event) => {
                put({ email: event.target.value });
                forget();
              }}
            />
            <p className="fill-says">
              {role === "admin"
                ? "Can also invite and remove people."
                : "Works with you, and with their own agent."}{" "}
              The invitation works for seven days.
            </p>
          </div>
          <StampPlace>
            <Icon name="person" size={20} pen={1.7} />
          </StampPlace>
        </div>
        {person?.role === "owner" && (
          <Segments
            label="What they may do"
            size={38}
            value={role}
            options={[
              { id: "member", name: "Member" },
              { id: "admin", name: "Admin" },
            ]}
            onPick={(role) => put({ role })}
          />
        )}
        {failed && (
          <div className="fill-wrong">
            <Wrong>{failed.says}</Wrong>
            {to && <Button onClick={() => props.onShow(to)}>Show it</Button>}
            {failed.settings && (
              <Button onClick={() => void navigate({ to: "/settings", search: { tab: "team" } })}>
                Let them back in
              </Button>
            )}
          </div>
        )}
        <div className="fill-foot">
          <Button
            kind="bare"
            size={40}
            onClick={() => {
              drop();
              props.onClose();
            }}
          >
            Cancel
          </Button>
          <Button kind="do" size={40} type="submit" waiting={!isReady || busy}>
            Send it
          </Button>
        </div>
      </form>
    </Post>
  );
}
