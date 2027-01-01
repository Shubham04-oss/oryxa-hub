// Search over the whole window, from anywhere: ⌘K, the sidebar, Home, or the Mac app's own menu. Without a
// word it has what was open lately and what can be done. With one: what was said in the person's chats, their
// work and chats, people and agents, files, and always the way to ask their own agent about it.
import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type AgentView, useAgents } from "./agents.tsx";
import type { Person } from "./auth.tsx";
import { isAdminRole } from "./data/auth.ts";
import { type ChatSummary, sayingWho } from "./data/chats.ts";
import { type Listed, listDocuments } from "./data/documents.ts";
import { type Frame, useTimeZone } from "./data/frame.ts";
import { type Job, useJobs } from "./data/jobs.ts";
import { type FoundWords, searchWords } from "./data/search.ts";
import { awayOf, datesIn, daysIn } from "./data/settings.ts";
import type { TeamMember } from "./data/team.ts";
import { useFade } from "./fade.ts";
import { memberDisplayName } from "./pages/team.tsx";
import { catchFocus } from "./panel.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { Face } from "./parts/people.tsx";
import { Stamp } from "./parts/stamp.tsx";
import { useRoom } from "./room.ts";
import { useShared } from "./shared.tsx";
import { useTabs } from "./tabs.tsx";
import { type AgentState, Icon, IconButton, Mascot } from "./ui.tsx";
import { inOne, upper } from "./words.ts";

/** What the Mac app's menu sends too (desktop/src/menus.ts), so there is one way in. */
const ASKED = "oryxa-hub:search";
export const askFind = () => dispatchEvent(new Event(ASKED));

type FindProps = {
  person: Person;
  chats?: readonly ChatSummary[];
  team?: readonly TeamMember[];
  working?: Frame["working"];
  /** Opens a document beside the chat. */
  onFile(doc: Listed): void;
};

export function Find(props: FindProps) {
  const [open, setOpen] = useState(false);
  /** What had the keyboard, and has it again after. */
  const before = useRef<HTMLElement>(undefined);
  const picked = useRef(false);
  useEffect(() => {
    const ask = () => {
      const from = document.activeElement;
      if (from instanceof HTMLElement && !from.closest(".find")) before.current = from;
      picked.current = false;
      // At once, as they may be typing already.
      flushSync(() => setOpen(true));
    };
    const key = (event: KeyboardEvent) => {
      const isPlain = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
      if (!isPlain || event.key.toLowerCase() !== "k" || event.defaultPrevented) return;
      event.preventDefault();
      askFind();
    };
    // ⌘L is for the address of the Browser, which has the keyboard then (mac-browser.tsx).
    const away = () => {
      picked.current = true;
      setOpen(false);
    };
    addEventListener(ASKED, ask);
    addEventListener("oryxa-hub:address", away);
    addEventListener("keydown", key);
    return () => {
      removeEventListener(ASKED, ask);
      removeEventListener("oryxa-hub:address", away);
      removeEventListener("keydown", key);
    };
  }, []);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="find-veil" data-over />
        <Dialog.Popup
          className="find"
          // Where they go from here has its own use for the keyboard.
          finalFocus={() => !picked.current && (hadIt(before.current) ?? true)}
        >
          <Dialog.Title className="sr-only">Search</Dialog.Title>
          <Sheet
            {...props}
            onClose={() => setOpen(false)}
            onPick={(go) => {
              picked.current = true;
              setOpen(false);
              go();
              typesOn();
            }}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What had the keyboard; or what opens that again, where it went as Search came. */
const hadIt = (el: HTMLElement | undefined) =>
  el?.checkVisibility() === false
    ? document.querySelector<HTMLElement>(".drawer-button, .corner > button")
    : el;

/** For a second: where they went the message box takes the keyboard, unless something else there has. */
function typesOn() {
  let looks = 0;
  const look = setInterval(() => {
    catchFocus(document.querySelector(".box textarea:enabled"));
    looks += 1;
    if (looks === 20) clearInterval(look);
  }, 50);
}

type Row = {
  id: string;
  name: string;
  line?: string;
  /** At its end: when it was, or what it is. */
  at?: string;
  face: ReactNode;
  /** Which of its two lines is what was said, with the words marked in it. */
  said?: "name" | "line";
  go(): void;
};
type Group = { head: string; rows: readonly Row[] };

/** Without its accents and capitals, letter by letter, as the hub looks too (agent/lib/said.ts). */
const plain = (words: string) => words.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const wordsIn = (q: string) => plain(q).split(/\s+/).filter(Boolean);
/** Whether all the words are in it, in any order. */
const has = (text: string, q: string) => {
  const low = plain(text);
  return wordsIn(q).every((word) => low.includes(word));
};

/** The words that were looked for, marked in a line that has them, which begins where they can be seen. */
function Marked({ text, q }: { text: string; q: string }) {
  // So much of the line stands before the first of the words: a row shows little more than twice that.
  const before = useRoom().size === "tiny" ? 12 : 32;
  const letters = [...text];
  const on = new Set<number>();
  // Where each letter of the plain words came from: one can become two, or none.
  const from = letters.flatMap((letter, i) => [...plain(letter)].map(() => i));
  const low = letters.map(plain).join("");
  for (const word of wordsIn(q))
    for (let at = low.indexOf(word); at >= 0; at = low.indexOf(word, at + 1))
      for (let i = at; i < at + word.length; i++) on.add(from[i]);
  const first = on.size ? Math.min(...on) : 0;
  const cut = Math.max(0, first - before);
  // At a word's start, if one begins before what was found.
  const space = letters.indexOf(" ", cut);
  const start = cut && space < first ? Math.max(cut, space) : cut;
  const runs: { words: string; on: boolean }[] = start > 0 ? [{ words: "…", on: false }] : [];
  letters.forEach((letter, i) => {
    if (i < start) return;
    const last = runs.at(-1);
    if (last?.on === on.has(i)) last.words += letter;
    else runs.push({ words: letter, on: on.has(i) });
  });
  return runs.map(({ words, on }, i) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: a run is nothing but its place.
    on ? <mark key={i}>{words}</mark> : words,
  );
}

/** The most of one kind: a word more finds the rest. */
const MOST = 4;
/** The hub looks for nothing shorter. */
const LEAST = 2;
/** So long after the last letter does the hub hear of it. */
const PAUSE_MS = 100;
/** What comes sooner than this has its own place: nobody has read the list yet, or pressed a key in it. */
const SOON_MS = 400;
const AGAIN_MS = 5000;

/** What was said with these words in it: read as they are typed, the newest alone, and kept while it is open. */
function useSaid(q: string) {
  const [answers, setAnswers] = useState<Readonly<Record<string, readonly FoundWords[]>>>({});
  /** The word whose answer came too late to be put above what is there. */
  const [late, setLate] = useState<string>();
  const [away, setAway] = useState(false);
  const known = useRef(answers);
  known.current = answers;
  useEffect(() => {
    setLate(undefined);
    setAway(false);
    if (q.length < LEAST || known.current[q]) return;
    const typed = performance.now();
    const stop = new AbortController();
    const { signal } = stop;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () =>
      searchWords(q, signal).then(
        (found) => {
          if (signal.aborted) return;
          if (performance.now() - typed > SOON_MS) setLate(q);
          setAway(false);
          setAnswers((now) => ({ ...now, [q]: found }));
        },
        () => {
          if (signal.aborted) return;
          setAway(true);
          timer = setTimeout(ask, AGAIN_MS);
        },
      );
    timer = setTimeout(ask, PAUSE_MS);
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [q]);
  const answer = answers[q];
  /** Of what a shorter word found, those that have the longer one too: until the hub has said. */
  const before = () => {
    for (let end = q.length - 1; end >= LEAST; end--) {
      const had = answers[q.slice(0, end)];
      if (had) return had.filter(({ text }) => has(text, q));
    }
    return [];
  };
  const isLate = late === q;
  return {
    found: answer && !isLate ? answer : before(),
    after: isLate ? answer : undefined,
    isKnown: !!answer || q.length < LEAST,
    away,
  };
}

/** A sign has a round place, where a stamp and a face stand by themselves. */
const sign = (icon: ReactNode) => <span className="find-sign">{icon}</span>;
const chatSign = sign(<Drawing name="chat" size={17} pen={2.4} plain />);

/** What this person has here, as rows: their chats and jobs, the people and agents, files, what to do. */
function useRows({ person, chats = [], team = [], working = [], onFile }: FindProps) {
  const { all = [], of, open } = useAgents();
  const { chats: shared = [], peopleIn } = useShared();
  const { begin, tell } = useTabs();
  const navigate = useNavigate();
  const zone = useTimeZone();
  const dayOf = daysIn(zone);
  const { time } = datesIn(zone);
  const chief = all.find(({ main }) => main);
  const main = chats.find((one) => one.main);
  const jobs = useJobs(main?.id)?.list ?? [];
  const [documents, setDocuments] = useState<readonly Listed[]>([]);
  useEffect(() => {
    // Without them there are none to find.
    listDocuments().then(setDocuments, () => undefined);
  }, []);

  const isWorking = (id: string) => working.some((one) => one.conversationId === id);
  const when = (id: string, at: string) => {
    if (isWorking(id)) return "Now";
    const day = dayOf(Date.parse(at));
    return day === "Today" ? time(Date.parse(at)) : day;
  };
  const poseIn = (agent: AgentView, chat?: string): AgentState => {
    if (agent.off) return "Off";
    // The chief of staff hands the long work on and stays at hand.
    const works = chat ? isWorking(chat) : !agent.main && working.some((w) => w.agent === agent.id);
    return works ? "Working" : "Idle";
  };
  const stamp = (agent: AgentView, chat?: string) => (
    <Stamp agent={agent} size="xs" state={poseIn(agent, chat)} />
  );
  const agentOf = (id?: string) => all.find((one) => one.id === id) ?? chief ?? of();
  const goTo = (id: string) => () => void navigate({ to: "/chat/$id", params: { id } });

  const jobRow = ({ id, title, agent, state, since, ended = since }: Job): Row => {
    const who = agentOf(agent);
    return {
      ...{ id: `chat ${id}`, name: title, line: `${who.name} ${DOES[state] ?? "has it"}` },
      ...{ at: when(id, ended), face: stamp(who, id), go: goTo(id) },
    };
  };
  const chatRow = ({ id, title, lastActive }: ChatSummary): Row => ({
    ...{ id: `chat ${id}`, name: title, line: `A chat with ${of(id).name}` },
    ...{ at: when(id, lastActive), face: stamp(of(id), id), go: goTo(id) },
  });
  const sharedRow = ({ id, title, lastActive }: (typeof shared)[number]): Row => {
    const others = peopleIn(id).filter((mate) => mate.id !== person.id);
    return {
      ...{ id: `shared ${id}`, name: title, at: when(id, lastActive) },
      line: `A shared chat${others.length ? ` with ${inOne(others.map(({ name }) => name))}` : ""}`,
      face: sign(<Icon name="mates" size={17} pen={1.8} />),
      go: () => void navigate({ to: "/shared/$id", params: { id } }),
    };
  };
  /** Their work and chats, the newest first. */
  const work = [
    ...jobs.map((job) => ({ row: jobRow(job), last: job.ended ?? job.since })),
    ...chats.filter((one) => !one.main).map((one) => ({ row: chatRow(one), last: one.lastActive })),
    ...shared.map((one) => ({ row: sharedRow(one), last: one.lastActive })),
  ]
    .sort((a, b) => Date.parse(b.last) - Date.parse(a.last))
    .map(({ row }) => row);

  const mainRow: Row[] = main
    ? [
        {
          ...{ id: `chat ${main.id}`, name: chief?.name ?? "Your agent" },
          ...{ line: "Your one long chat", face: chief && stamp(chief), go: goTo(main.id) },
          at: working.some(({ askedIn }) => askedIn === main.id)
            ? "Now"
            : when(main.id, main.lastActive),
        },
      ]
    : [];
  const folk: Row[] = [
    ...all.map((agent) => ({
      ...{ id: `agent ${agent.id}`, name: agent.name, line: agent.job, at: "Agent" },
      face: stamp(agent),
      go: () =>
        main && agent.main
          ? goTo(main.id)()
          : void navigate({ to: "/agents/$id", params: { id: agent.id ?? "" } }),
    })),
    ...team
      .filter(({ id }) => id !== person.id)
      .map((mate) => {
        const away = awayOf(mate, zone);
        return {
          ...{ id: `mate ${mate.id}`, name: memberDisplayName(mate) },
          line: upper([mate.title, away && `away ${away}`].filter(Boolean).join(", ")),
          ...{ at: "Teammate", face: <MateFace id={mate.id} name={memberDisplayName(mate)} /> },
          go: () => void navigate({ to: "/teammates/$id", params: { id: mate.id } }),
        };
      }),
  ];
  const files: Row[] = documents.map((doc) => ({
    ...{ id: `file ${doc.id}`, name: doc.title, at: dayOf(Date.parse(doc.updated)) },
    line: `A document${doc.version > 1 ? `, version ${doc.version}` : ""}`,
    face: sign(<Drawing name="page" size={17} pen={2.4} plain />),
    go: () => onFile(doc),
  }));
  const acts: Row[] = [
    {
      ...{ id: "new agent", name: "New agent", line: "For a job that keeps coming back" },
      face: sign(<Icon name="plus" size={17} pen={1.8} />),
      go: () => void navigate({ to: "/agents", search: { new: true } }),
    },
    ...(isAdminRole(person.role)
      ? [
          {
            ...{ id: "invite", name: "Invite someone", line: `To ${person.organizationName}` },
            face: sign(<Icon name="person" size={17} pen={1.8} />),
            go: () => void navigate({ to: "/teammates", search: { new: true } }),
          },
        ]
      : []),
    {
      ...{ id: "new chat", name: "New chat", line: "For a big topic of its own" },
      face: chatSign,
      go: () => begin(chief?.id),
    },
  ];
  /** A line that was said: in the main chat it is the row itself, in another it says what that has. */
  const saidRow = ({ conversationId: id, title, agent, who, text, at }: FoundWords): Row => {
    const isYou = who === "you";
    if (id !== main?.id)
      return {
        ...{ id: `chat ${id}`, name: title, line: sayingWho({ who, text }), said: "line" },
        ...{ at: when(id, at), face: stamp(agentOf(agent), id), go: goTo(id) },
      };
    // A day's own name keeps its capital.
    const day = dayOf(Date.parse(at)).replace(/^(To|Yes)/, (start) => start.toLowerCase());
    return {
      ...{ id: `said ${at} ${who}`, name: text, said: "name", face: chatSign, go: goTo(id) },
      line: `${isYou ? "You" : agentOf(agent).name}, ${day}`,
      at: time(Date.parse(at)),
    };
  };
  // An older hub has no main chat: it is a new one with the main agent.
  const ask = (q: string) => tell(chief ?? open, { text: q, files: [] });
  const isRunning = ({ at }: Row) => at === "Now";
  const lately = [...work.filter(isRunning), ...work.filter((row) => !isRunning(row))].slice(0, 2);
  return {
    chief,
    lately: [...mainRow, ...lately],
    ...{ work, folk, files, acts, saidRow, ask },
    isMain: ({ conversationId }: FoundWords) => conversationId === main?.id,
  };
}

/** What an agent does with a job, after its name. */
const DOES: Record<Job["state"], string> = {
  in_line: "has it next",
  working: "is on it",
  paused: "has paused it",
  asking: "needs you for it",
  done: "did it",
  failed: "could not finish it",
  stopped: "was stopped",
};

function MateFace({ id, name }: { id: string; name: string }) {
  return <Face name={name} tone={useShared().faces.get(id)?.tone} size={38} />;
}

/** The rows are made once, and only looked through with each letter. */
const Sheet = ({ onClose, onPick, ...props }: FindProps & Leave) => (
  <Looked rows={useRows(props)} onClose={onClose} onPick={onPick} />
);
type Leave = {
  onClose(): void;
  /** Closes it and goes there. */
  onPick(go: () => void): void;
};

function Looked({ rows, onClose, onPick }: Leave & { rows: ReturnType<typeof useRows> }) {
  const [words, setWords] = useState("");
  const q = words.trim().replace(/\s+/g, " ");
  const { found, after, isKnown, away } = useSaid(q);
  const name = rows.chief?.name ?? "your agent";
  const field = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useFade(sheet);
  const close = useRef(onClose);
  close.current = onClose;
  // The window gives it the keyboard a frame later.
  useLayoutEffect(() => field.current?.focus(), []);
  useEffect(() => {
    // Asked for again while it is open: from the start.
    const again = () => {
      setWords("");
      field.current?.focus();
    };
    // ⌘W from the Mac app's menu: what lies over the window goes first, and no tab.
    const shut = (event: Event) => {
      event.preventDefault();
      close.current();
    };
    addEventListener(ASKED, again);
    addEventListener("oryxa-hub:close-tab", shut);
    return () => {
      removeEventListener(ASKED, again);
      removeEventListener("oryxa-hub:close-tab", shut);
    };
  }, []);

  const groups: Group[] = [];
  const add = (head: string, list: readonly Row[]) =>
    list.length && groups.push({ head, rows: list.slice(0, MOST) });
  if (!q) {
    add("Lately", rows.lately);
    add("Do", rows.acts);
  } else {
    const named = (list: readonly Row[]) =>
      list.filter((row) => has(`${row.name} ${row.line ?? ""}`, q));
    const there = new Set<string>();
    /** Each chat once: the newest line that was said in it, before one that only is called so. */
    const once = (list: readonly Row[]) => list.filter(({ id }) => !there.has(id) && there.add(id));
    add(`In your chat with ${name}`, once(found.filter(rows.isMain).map(rows.saidRow)));
    const others = found.filter((one) => !rows.isMain(one)).map(rows.saidRow);
    add("Work and chats", once([...others, ...named(rows.work)]));
    add("People and agents", named(rows.folk));
    add("Files", named(rows.files));
    add("Do", named(rows.acts));
    // Late, it stands under what is there, so that nothing moves under the hand.
    add("In your chats", once((after ?? []).map(rows.saidRow)));
    const isNone = isKnown && !groups.length;
    groups.push({
      head: "",
      rows: [
        {
          ...{ id: "ask", name: `Ask ${name} about “${q}”` },
          line: isNone
            ? `Nothing here has that name, but ${name} may know`
            : "It knows everything you two have talked about",
          face: sign(<Icon name="send" size={17} pen={1.8} />),
          go: () => rows.ask(q),
        },
      ],
    });
  }

  // The highlight stays with its row by the row's value, wherever that goes. What comes at once is a new
  // list instead, with new values: the first of it is highlighted, unless they have moved to another.
  const all = groups.flatMap((group) => group.rows);
  const first = all[0]?.id;
  const [at, setAt] = useState<string>();
  const [list, setList] = useState({ q, first, n: 0 });
  if (list.q !== q || list.first !== first) {
    const stays = list.q === q && (after || (at !== undefined && at !== list.first));
    setList({ q, first, n: stays ? list.n : list.n + 1 });
  }
  const keyOf = ({ id }: Row) => `${list.n} ${id}`;
  return (
    <Autocomplete.Root
      inline
      open
      mode="none"
      items={groups.map(({ head, rows }) => ({ head, items: rows.map(keyOf) }))}
      value={words}
      onValueChange={(next, { reason }) => {
        // What is picked is not what they typed.
        if (reason === "input-change" || reason === "input-clear") setWords(next);
      }}
      autoHighlight="always"
      keepHighlight
      highlightItemOnHover={false}
      onItemHighlighted={(value) =>
        setAt(typeof value === "string" ? value.slice(value.indexOf(" ") + 1) : undefined)
      }
    >
      <div className="find-top">
        <Mascot character={rows.chief?.character ?? 0} state="Idle" size={46} whole />
        <Autocomplete.Input
          ref={field}
          className="find-field"
          aria-label={`Search, or ask ${name}`}
          placeholder={`Search, or ask ${name}`}
          spellCheck={false}
        />
        {words && (
          <IconButton
            label="Clear"
            icon="close"
            size={36}
            iconSize={13}
            pen={2.2}
            tip={false}
            className="find-clear"
            onClick={() => {
              setWords("");
              field.current?.focus();
            }}
          />
        )}
        <button type="button" className="find-esc" onClick={onClose}>
          Esc
        </button>
      </div>
      <div className="find-sheet" ref={sheet}>
        <Autocomplete.List className="find-list" aria-label="Found">
          {groups.map(({ head, rows }) => (
            <Autocomplete.Group
              key={head}
              items={rows.map(keyOf)}
              className="find-group"
              data-ask={(!head && groups.length > 1) || undefined}
            >
              {head && (
                <Autocomplete.GroupLabel className="find-head">{head}</Autocomplete.GroupLabel>
              )}
              {rows.map((row) => (
                <Autocomplete.Item
                  key={row.id}
                  value={keyOf(row)}
                  className="find-row"
                  onClick={() => onPick(row.go)}
                >
                  <span className="find-face">{row.face}</span>
                  <span className="find-words">
                    <span className="find-name cut">
                      {row.said === "name" ? <Marked text={row.name} q={q} /> : row.name}
                    </span>{" "}
                    <span className="find-line cut">
                      {row.said === "line" ? <Marked text={row.line ?? ""} q={q} /> : row.line}
                    </span>
                  </span>{" "}
                  <span className="find-at">{row.at}</span>
                  <span className="find-enter" aria-hidden="true">
                    <Icon name="enter" size={16} pen={2} />
                  </span>
                </Autocomplete.Item>
              ))}
            </Autocomplete.Group>
          ))}
        </Autocomplete.List>
        {away && (
          <p className="find-away" role="status">
            Your chats can’t be searched right now. It tries again by itself.
          </p>
        )}
      </div>
      <Autocomplete.Status className="sr-only">
        {q && isKnown && `${all.length - 1} found`}
      </Autocomplete.Status>
    </Autocomplete.Root>
  );
}
