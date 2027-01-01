// The small window under the Mac's menu bar icon (Mac app 0.7.0): what needs the person, what runs, the next
// reminder, and a box to ask in. A page of its own, outside the frame. The Mac draws the window: its frost,
// corners and shadow, so this is only what lies in it, and says how high that is.

import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { AgentsProvider, type AgentView, useAgents } from "../agents.tsx";
import { Covered, covers, needsItsCard, useFits } from "../asked.tsx";
import { type Person, useSession } from "../auth.tsx";
import { askMain } from "../data/ask.ts";
import { HubError, isCode } from "../data/auth.ts";
import { type ChatSummary, listChats } from "../data/chats.ts";
import {
  type Frame,
  frameChanged,
  frameChanges,
  loadFrame,
  loadTimeZone,
  useTimeZone,
} from "../data/frame.ts";
import { type Inbox, loadInbox, type OpenItem, useAnswers } from "../data/inbox.ts";
import { listSchedules, type Timed } from "../data/schedules.ts";
import { daysIn } from "../data/settings.ts";
import { needsYou } from "../home-words.ts";
import { useNoticePictures } from "../notice-picture.tsx";
import { useFocusKept } from "../panel.tsx";
import { drawingFor } from "../parts/about.ts";
import { Post } from "../parts/cards.tsx";
import { Ring } from "../parts/controls.tsx";
import { Drawing } from "../parts/drawing.tsx";
import { Stamp } from "../parts/stamp.tsx";
import { oneAtATime } from "../shared.tsx";
import { actLabel } from "../tool-row.tsx";
import { type Answer, type AnswerState, Button, IconButton, useAgain, useHeld } from "../ui.tsx";

/** Opens one of the app's pages in its own window; this one goes. */
const open = (path: string) =>
  window.thisMac?.menuBar ? void window.thisMac.menuBar.open(path) : location.assign(path);

export function MenuBarPage() {
  const session = useSession();
  const { status, person, reload } = session;
  const page = useRef<HTMLElement>(null);
  // It shows once its height was said, and follows each change of it. Out of sight nothing is drawn, so
  // there only what is in it says that it changed.
  useEffect(() => {
    const el = page.current;
    if (!el) return;
    const say = () => void window.thisMac?.menuBar?.fit(el.offsetHeight);
    const size = new ResizeObserver(say);
    size.observe(el);
    const things = new MutationObserver(() => document.hidden && say());
    things.observe(el, { childList: true, characterData: true, subtree: true });
    say();
    return () => {
      size.disconnect();
      things.disconnect();
    };
  }, []);
  useAgain(status === "unreachable", reload);
  return (
    // What is higher than the screen scrolls in the window that is as high as that.
    <div className="menu-bar">
      <main ref={page}>
        {person ? (
          // One per person, so nothing one person loaded is ever shown to the next.
          <Inside key={person.id} person={person} onSignedOut={reload} />
        ) : status === "signed-out" ? (
          <>
            <Head says="You’re signed out." />
            <Button kind="do" size={38} onClick={() => open("/sign-in")}>
              Sign in
            </Button>
          </>
        ) : status === "removed" ? (
          <Head says="You are no longer in this team." />
        ) : status === "unreachable" ? (
          <Away />
        ) : (
          <Head says="One moment." />
        )}
        <Foot isIn={!!person} />
      </main>
    </div>
  );
}

const Head = (props: { agent?: AgentView; says: string }) => (
  <header className="bar-head">
    <Stamp agent={props.agent ?? { character: 0, main: true }} size="s" />
    <h1>{props.says}</h1>
  </header>
);

/** As the icon in the menu bar says it. */
const Away = () => (
  <>
    <Head says="Reconnecting." />
    <p className="bar-says" role="status">
      It looks for the hub, and comes back by itself.
    </p>
  </>
);

function Foot({ isIn }: { isIn: boolean }) {
  const mac = window.thisMac;
  const acts: [string, () => void][] = [
    ["Open Oryxa", () => void (mac?.menuBar ? mac.menuBar.open() : location.assign("/"))],
    ...(mac && isIn ? [["Workspace", () => void mac.openWorkspace()] as [string, () => void]] : []),
    ...(isIn ? [["Settings", () => open("/settings")] as [string, () => void]] : []),
    ...(mac?.menuBar ? [["Quit", () => void mac.menuBar?.quit()] as [string, () => void]] : []),
  ];
  return (
    <footer className="bar-foot">
      {acts.map(([name, act]) => (
        <button
          key={name}
          type="button"
          onClick={act}
          // Those at the other end begin with it.
          data-far={name === (isIn ? "Settings" : "Quit") || undefined}
        >
          {name}
        </button>
      ))}
    </footer>
  );
}

/** What this window has of the hub. */
type Bar = {
  /** When it was asked. */
  at: number;
  frame: Frame;
  open: Inbox["open"];
  chats: readonly ChatSummary[];
  reminder?: Timed;
};
async function loadBar(): Promise<Bar> {
  const at = Date.now();
  // The parts that an older hub does not have are left out; the hub being away shows in the others.
  const [frame, { open }, { conversations }, times] = await Promise.all([
    loadFrame(),
    loadInbox(),
    listChats(),
    listSchedules().catch(() => undefined),
    loadTimeZone().catch(() => undefined),
  ]);
  const reminder = times?.schedules
    .filter(({ kind, on, next }) => kind === "reminder" && on && next)
    .sort((a, b) => Date.parse(a.next ?? "") - Date.parse(b.next ?? ""))
    .at(0);
  return { at, frame, open, chats: conversations, reminder };
}

/** So often is it read while it is there to see. Hidden, it asks the hub for nothing. */
const LOOK_MS = 10_000;
/** So soon after a message the hub may not count its reply yet. */
const BEGINS_MS = 3_000;

function useBar(onSignedOut: () => void) {
  const [bar, setBar] = useState<Bar>();
  const [away, setAway] = useState(false);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  useEffect(() => {
    let live = true;
    const read = oneAtATime(() =>
      loadBar().then(
        (next) => {
          if (!live) return;
          setBar(next);
          setAway(false);
        },
        (error) => {
          if (!live) return;
          if (error instanceof HubError && error.status === 401) signedOut.current();
          else setAway(true);
        },
      ),
    );
    read();
    const look = () => document.visibilityState === "visible" && read();
    const tick = setInterval(look, LOOK_MS);
    // Each time it opens, and after an answer.
    addEventListener("focus", read);
    frameChanges.addEventListener("change", look);
    return () => {
      live = false;
      clearInterval(tick);
      removeEventListener("focus", read);
      frameChanges.removeEventListener("change", look);
    };
  }, []);
  return { bar, away };
}

function Inside({ person, onSignedOut }: { person: Person; onSignedOut: () => void }) {
  const { bar, away } = useBar(onSignedOut);
  return (
    <AgentsProvider chats={bar?.chats}>
      <Things person={person} bar={bar} away={away} />
    </AgentsProvider>
  );
}

/** The most rows of a kind: the app's own window has the rest. */
const MOST = 3;

/** A yes that can be given here. A form, a command on their Mac and a question with choices are for the chat. */
const canAnswer = ({ kind, ask, macPrompt, options }: OpenItem) =>
  kind === "approval" &&
  !ask &&
  !macPrompt &&
  ["approve", "deny"].every((id) => options.some((option) => option.id === id));

function Things({ person, bar, away }: { person: Person; bar?: Bar; away: boolean }) {
  useNoticePictures();
  const { all = [], of } = useAgents();
  const { states, respond } = useAnswers();
  const zone = useTimeZone();
  /** What was just asked in the box, until the window opens again. */
  const [said, setSent] = useState<{ text: string; chat: string; at: number }>();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const opens = () => {
      setSent(undefined);
      field.current?.focus();
    };
    addEventListener("focus", opens);
    field.current?.focus();
    return () => removeEventListener("focus", opens);
  }, []);
  // What the keyboard was on goes with its answer.
  const kept = useFocusKept(() => field.current?.focus());
  const chief = all.find(({ main }) => main);
  const name = chief?.name ?? "Your agent";

  const waiting = useMemo(
    () => (bar?.open ?? []).filter(({ id }) => states[id] !== "sent"),
    [bar, states],
  );
  const front = waiting.find(canAnswer);
  const shown = [...(front ? [front] : []), ...waiting.filter((one) => one !== front)].slice(
    0,
    MOST,
  );
  // In the order of the Inbox, but that the one to answer here is always among them.
  shown.sort((a, b) => waiting.indexOf(a) - waiting.indexOf(b));
  // What the agent asks back stands in its place.
  const sent = waiting.some(({ conversationId }) => conversationId === said?.chat)
    ? undefined
    : said;
  const isHis = (one: { conversationId: string | null }) => one.conversationId === sent?.chat;
  const atWork = bar?.frame.working ?? [];
  const working = atWork.filter((one) => !isHis(one));
  const isOver = !!sent && !!bar && bar.at - sent.at > BEGINS_MS && !atWork.some(isHis);
  const { reminder } = bar ?? {};
  const whoAsks = ({ id, job, conversationId }: OpenItem) => {
    const says = bar?.frame.waiting?.find((one) => one.id === id)?.agent;
    return (
      all.find((agent) => agent.name === says) ?? of(job?.askedIn ?? conversationId ?? undefined)
    );
  };
  const more = waiting.length - shown.length;
  const says =
    sent && !isOver ? `${name} is on it.` : bar ? needsYou(waiting.length) : "One moment.";
  // All that stands over the one to answer here.
  const over = [says, away, sent?.text, ...shown.slice(0, front && shown.indexOf(front))];
  const moved = over.map((one) => (typeof one === "object" ? one.id : one)).join("\n");
  return (
    <>
      {away && !bar ? <Away /> : <Head agent={chief} says={says} />}
      {away && bar && (
        <p className="bar-says" role="status">
          Reconnecting. This is from before.
        </p>
      )}
      <ul className="bar-rows" {...kept}>
        {sent && (
          <Row
            face={<Stamp agent={chief ?? of()} size="xs" state={isOver ? "Finished" : "Working"} />}
            name={sent.text}
            line={isOver ? "Finished" : "Just now"}
            runs={!isOver}
            path={`/chat/${sent.chat}`}
          />
        )}
        {shown.map((item) => (
          <Asks
            key={item.id}
            item={item}
            agent={whoAsks(item)}
            isFront={item === front}
            moved={`${item === front}\n${moved}`}
            state={states[item.id]}
            onAnswer={(answer) => respond(item, answer)}
          />
        ))}
        {more > 0 && <Row face={null} name={`${more} more in your Inbox`} path="/inbox" isMore />}
        {working.slice(0, MOST).map(({ agent: id, title, progress, conversationId, askedIn }) => {
          const agent = all.find((one) => one.id === id) ?? of(conversationId ?? undefined);
          const chat = askedIn ?? conversationId;
          const says = progress ? `${agent.name}, ${progress.done} of ${progress.of}` : agent.name;
          return (
            <Row
              key={`${id} ${conversationId}`}
              face={<Stamp agent={agent} size="xs" state="Working" />}
              // The main chat is called nothing.
              name={title ?? `${agent.name} is at work`}
              line={title ? says : "In your chat"}
              runs
              path={chat ? `/chat/${chat}` : "/"}
            />
          );
        })}
        {reminder && (
          <Row
            face={<Drawing name={drawingFor(reminder.text, "bell")} size={28} pen={1.6} />}
            name={reminder.text}
            line={`Reminder ${whenOf(reminder, zone)}`}
            path={reminder.conversationId ? `/chat/${reminder.conversationId}` : "/"}
          />
        )}
      </ul>
      <Box
        person={person.id}
        name={name}
        field={field}
        onSent={(text, chat) => {
          setSent({ text, chat, at: Date.now() });
          frameChanged();
        }}
      />
    </>
  );
}

/** "at 17:00", "tomorrow at 09:00", "on Monday at 09:00". */
function whenOf({ next, time }: Timed, zone?: string) {
  const day = daysIn(zone)(Date.parse(next ?? ""));
  if (day === "Today") return `at ${time}`;
  return `${day === "Tomorrow" ? "tomorrow" : `on ${day}`} at ${time}`;
}

/** One line of post, which opens what it is about. */
function Row(props: {
  face: ReactNode;
  name: string;
  line?: string;
  /** It runs now. */
  runs?: boolean;
  path: string;
  raised?: boolean;
  /** Its name in full, however long. */
  isWhole?: boolean;
  isMore?: true;
  /** What can be done with it here. */
  children?: ReactNode;
}) {
  return (
    <Post as="li" open className="bar-row" raised={props.raised} data-more={props.isMore}>
      <button type="button" className="bar-open" onClick={() => open(props.path)}>
        {props.face && <span className="bar-face">{props.face}</span>}
        <span className="bar-words">
          <span className={props.isWhole ? "bar-name" : "bar-name cut"}>{props.name}</span>{" "}
          {props.line && <span className="bar-line cut">{props.line}</span>}
        </span>
        {props.runs && <Ring size={13} />}
      </button>
      {props.children}
    </Post>
  );
}

/** More than this is no name of a row, and is read in the Inbox. */
const LONG = 200;

function Asks(props: {
  item: OpenItem;
  agent: AgentView;
  /** The one that is answered here. */
  isFront: boolean;
  /** Changes with whatever moves it: a press meant for what was there is not for it. */
  moved: string;
  state?: AnswerState;
  onAnswer(answer: Answer): void;
}) {
  const { item, isFront, state } = props;
  const all = covers(item);
  const { title, lines, rest } = all;
  const chat = item.job?.askedIn ?? item.conversationId;
  const held = useHeld(props.moved);
  const [box, fits] = useFits();
  const isWhole = isFront && title.length <= LONG && !needsItsCard(item);
  const waiting = state === "sending" || state === "already";
  return (
    <Row
      face={<Stamp agent={props.agent} size="xs" state="Needs you" />}
      name={title}
      line={`${props.agent.name} asks`}
      path={chat ? `/chat/${chat}` : "/inbox"}
      raised={isFront}
      isWhole={isWhole}
    >
      {isFront && (
        <>
          {/* All that the yes covers: nobody says it to what they cannot see. */}
          {(lines.length > 0 || rest) && (
            <div ref={box} className="bar-covers covers" data-cut={!fits || undefined}>
              <Covered of={all} />
            </div>
          )}
          <div className="bar-acts" {...held}>
            {fits && isWhole ? (
              <Button
                kind="do"
                size={32}
                waiting={waiting}
                onClick={() => props.onAnswer({ optionId: "approve" })}
              >
                {actLabel({ id: "approve", label: "" }, item.tool)}
              </Button>
            ) : (
              <Button kind="do" size={32} onClick={() => open(`/inbox?item=${item.id}`)}>
                Read it first
              </Button>
            )}
            <Button
              kind="quiet"
              size={32}
              waiting={waiting}
              onClick={() => props.onAnswer({ optionId: "deny" })}
            >
              Not now
            </Button>
          </div>
          {state === "failed" && (
            <p className="error bar-wrong" role="alert">
              That did not go. Try again.
            </p>
          )}
          {state === "already" && (
            <p className="bar-wrong" role="status">
              This was answered already.
            </p>
          )}
        </>
      )}
    </Row>
  );
}

/** The box, whose words go to the main chat. */
function Box(props: {
  person: string;
  name: string;
  field: React.RefObject<HTMLInputElement | null>;
  onSent(text: string, chat: string): void;
}) {
  const [words, setWords] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [wrong, setWrong] = useState<string>();
  const [keys, setKeys] = useState<string>();
  useEffect(() => {
    const read = () =>
      window.thisMac?.shortcut?.().then(
        ({ value, taken, choices }) =>
          setKeys(
            taken || value === "Off" || !value
              ? undefined
              : choices.find((one) => one.value === value)?.name,
          ),
        () => undefined,
      );
    void read();
    // They may have picked another in Settings since.
    addEventListener("focus", read);
    return () => removeEventListener("focus", read);
  }, []);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = words.trim();
    if (!text || isSending) return;
    setIsSending(true);
    setWrong(undefined);
    try {
      const chat = await askMain(props.person, text);
      setWords("");
      props.onSent(text, chat);
    } catch (error) {
      const refused = error instanceof HubError && error.status < 500;
      setWrong(
        isCode(error, "agent_paused")
          ? `${props.name} is off. Turn it on in the app.`
          : // As of who they picked to answer: the chat has the words and the buttons for it.
            `That did not go. ${refused ? "Ask it in the app, which says why." : "Try again."}`,
      );
    } finally {
      setIsSending(false);
    }
  };
  return (
    <>
      <form className="bar-box" onSubmit={send}>
        <input
          ref={props.field}
          aria-label="What do you need?"
          placeholder="What do you need?"
          value={words}
          readOnly={isSending}
          spellCheck
          onChange={(event) => setWords(event.target.value)}
        />
        {keys && (
          <span className="bar-keys" aria-hidden="true">
            {keys}
          </span>
        )}
        <IconButton
          type="submit"
          label="Send"
          icon="send"
          kind="do"
          size={36}
          iconSize={16}
          pen={2.2}
          tip={false}
          className="bar-send"
          disabled={isSending}
        />
      </form>
      {wrong && (
        <p className="error bar-wrong" role="alert">
          {wrong}
        </p>
      )}
    </>
  );
}
