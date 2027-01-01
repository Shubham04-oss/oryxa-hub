// A chat that people share: what each of them and their agents said, and a box to write to them all. Who is in
// it stands at the foot of the strip of tools (rail.tsx), and what can be done about that at the tabs' end.
import { useNavigate } from "@tanstack/react-router";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useSession } from "../auth.tsx";
import { Composer } from "../composer.tsx";
import { HubError, isCode } from "../data/auth.ts";
import { type Box, boxOf, type Going, newChatId, putBack, putGoing } from "../data/chats.ts";
import { useTimeZone } from "../data/frame.ts";
import { dateIn, datesIn } from "../data/settings.ts";
import {
  letIn,
  type OpenShared,
  readShared,
  type SharedMessage,
  sayShared,
  takeOut,
} from "../data/shared.ts";
import { DayLine } from "../days.tsx";
import { AgentText } from "../markdown.tsx";
import { Menu } from "../menu.tsx";
import {
  ChatComes,
  MessageBox,
  RowEnd,
  useFocusKept,
  useIsCovered,
  usePlace,
  useWritesHere,
} from "../panel.tsx";
import { Question } from "../question.tsx";
import { backToWords } from "../seat.tsx";
import { agentLook, Face, oneAtATime, useShared } from "../shared.tsx";
import { lastOf, MySide, NOT_TAKEN, useAskOwn } from "../shared-agent.tsx";
import { LetIn } from "../shared-bar.tsx";
import { useGlide, useInParts, useReadingPlace } from "../thread.ts";
import {
  Empty,
  Icon,
  IconButton,
  type Load,
  Loaded,
  Mascot,
  NotAvailable,
  Notice,
  useAgain,
} from "../ui.tsx";

type Mate = OpenShared["people"][number];

export function SharedPage({ id }: { id: string }) {
  return <Open key={id} id={id} />;
}

function Open({ id }: { id: string }) {
  const { listen, faces, know } = useShared();
  const { reload } = useSession();
  const navigate = useNavigate();
  const [load, setLoad] = useState<Load<OpenShared>>({ state: "loading" });
  /** Not in it: never, or not any more. */
  const [out, setOut] = useState<"never" | "now">();
  const [failed, setFailed] = useState(false);
  const read = useMemo(() => {
    let had: OpenShared | undefined;
    return oneAtATime(async () => {
      try {
        had = await readShared(id, had);
        setLoad({ state: "ready", data: had });
        know(had);
        setOut(undefined);
        setFailed(false);
      } catch (error) {
        // Signed out, or off the team: who is signed in is asked again, and that page says it.
        const ended =
          error instanceof HubError && (error.status === 401 || error.code === "person_removed");
        const gone = ended || isCode(error, "shared_chat_not_found");
        if (gone) {
          const how = had ? "now" : "never";
          had = undefined;
          setLoad({ state: "loading" });
          if (ended) reload();
          else setOut((was) => was ?? how);
        } else if (error instanceof NotAvailable) setLoad({ state: "not-available" });
        // What is here stays, and is read on from as soon as the hub answers.
        else setLoad((was) => (was.state === "ready" ? was : { state: "unreachable" }));
        setFailed(!gone && !(error instanceof NotAvailable));
      }
    });
  }, [id, reload, know]);
  useEffect(() => {
    read();
    return listen(id, read);
  }, [id, read, listen]);
  useAgain(failed, read);
  const open = useMemo(() => {
    if (load.state !== "ready") return;
    // As the team calls them: the hub has no name for one who has not set theirs.
    const nameOf = (id: string, name: string) => faces.get(id)?.name || name.trim() || "Unnamed";
    const { chat, people, messages } = load.data;
    return {
      chat,
      people: people.map((one) => ({ ...one, name: nameOf(one.id, one.name) })),
      messages: messages.map(({ asks, ...one }) => ({
        ...one,
        name: nameOf(one.person, one.name),
        asks: asks && { ...asks, name: nameOf(asks.id, asks.name) },
      })),
    };
  }, [load, faces]);
  if (open && !out) return <SharedChat open={open} read={read} />;
  const onPick = () => void navigate({ to: "/chat/$id", params: { id: newChatId() } });
  return (
    <section className="chat" data-alone>
      {out ? (
        <Notice role="alert" loud={{ label: "New chat", onPick }}>
          {out === "now" ? "You are no longer in this chat." : "You are not in this chat."}
        </Notice>
      ) : (
        <Loaded load={load} retry={read}>
          {() => null}
        </Loaded>
      )}
      {!out && load.state === "loading" && <ChatComes />}
    </section>
  );
}

function SharedChat({ open, read }: { open: OpenShared; read: () => void }) {
  const { chat, messages, people } = open;
  const { person, faces } = useShared();
  const zone = useTimeZone();
  const dates = useMemo(() => datesIn(zone), [zone]);
  const [box] = useState(() => boxOf(person, `shared:${chat.id}`, false));
  const { draft } = useSyncExternalStore(box.listen, box.now, box.now);
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useReadingPlace(list);
  const toNewest = useGlide(list);
  // With the box, which has the words and outlives this page: those for one's own agent must never be
  // found there as if for everyone.
  const { unsent: notSent, to = "", going = [] } = box;
  const note = (what: Pick<Box, "unsent" | "to">) => {
    Object.assign(box, what);
    box.put(() => ({}));
  };
  const keys = useMemo(() => new Set(messages.map(({ key }) => key)), [messages]);
  // The hub had it after all, and only now says so.
  useEffect(() => {
    if (!notSent || !keys.has(notSent.key)) return;
    if (draft.trim() === notSent.text) box.put(() => ({ draft: "" }));
    note({ unsent: undefined });
  });
  const hasCome = going.some(({ key }) => keys.has(key));
  useEffect(() => {
    if (hasCome) putGoing(box, (now) => now.filter(({ key }) => !keys.has(key)));
  }, [hasCome, box, keys]);
  // A reload dropped the requests of these. The hub takes each once, so they go again, in their order.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens.
  useEffect(() => {
    if (!box.line) for (const one of going) if (!keys.has(one.key)) go(one);
  }, []);
  useWritesHere(field);
  /** Whose agent the next message asks; nobody's, once they are out of the chat. */
  const asked = people.find(({ id }) => id === to);
  const askOwn = useAskOwn(chat);
  const [notReached, setNotReached] = useState(false);
  const spoke = useMemo(() => lastOf(messages), [messages]);
  const left = useInParts(messages.length);
  // Not drawn anew with each letter that is typed.
  const said = useMemo(
    () =>
      messages.map((message, index) => {
        if (index < left) return null;
        const before = messages[index - 1];
        const at = Date.parse(message.at);
        const isNewDay = !before || dateIn(zone, Date.parse(before.at)) !== dateIn(zone, at);
        return (
          <Fragment key={message.n}>
            {isNewDay && <DayLine at={at} zone={zone} time />}
            <Said
              message={message}
              before={isNewDay ? undefined : before}
              dates={dates}
              note={
                message.asks && (
                  <Asks
                    mate={message.asks}
                    now={people.find(({ id }) => id === message.asks?.id)}
                    isOver={(spoke.get(message.asks.id) ?? 0) > message.n}
                  />
                )
              }
            />
          </Fragment>
        );
      }),
    [messages, left, people, spoke, zone, dates],
  );

  const send = () => {
    const text = draft.trim();
    toNewest();
    setNotReached(false);
    if (to === person) {
      note({ unsent: undefined });
      box.put(() => ({ draft: "" }));
      return void askOwn(text).then(
        // What they have begun to write since is for their own still.
        () => box.now().draft || note({ to: "" }),
        () => {
          note({ to: person });
          putBack(box, [{ text, files: [] }]);
          setNotReached(true);
        },
      );
    }
    const asks = asked?.id;
    // The same words again are the same message: the hub may have had it.
    const isAgain = notSent?.text === text && notSent.asks === asks;
    const key = isAgain ? notSent.key : newChatId();
    note({ unsent: undefined, to: "" });
    putGoing(box, (now) => [...now, { key, text, asks }]);
    box.put(() => ({ draft: "" }));
    go({ key, text, asks });
  };
  function go({ key, text, asks }: Going) {
    // Each after the one before, so that they stand as they were written.
    const sent = (box.line ?? Promise.resolve()).then(() =>
      sayShared(chat.id, { key, text, asks }),
    );
    box.line = sent.catch(() => undefined);
    sent.then(read, async (error) => {
      // It may be only the answer that was lost: the chat says.
      const now = await readShared(chat.id, open).catch(() => undefined);
      if (!now?.messages.some((one) => one.key === key)) {
        putBack(box, [{ text, files: [] }]);
        const why = isCode(error, "invalid_message") ? NOT_TAKEN : "Could not send it. Try again.";
        note({ unsent: { key, text, why, asks }, ...(box.to !== person && { to: asks ?? "" }) });
        putGoing(box, (now) => now.filter((one) => one.key !== key));
      }
      // Out of it, the page says so.
      read();
    });
  }
  const [hint, short] =
    to === person
      ? ["Ask your agent, where only you see it", "Ask privately"]
      : asked
        ? [`Ask ${asked.name}’s agent. ${asked.name} lets it answer.`, "Ask it here"]
        : ["Message everyone here", "To everyone"];
  // A tool that lies over the chat leaves only the message box in sight, so what waits stands on that.
  const isCovered = useIsCovered();
  const mine = <MySide open={open} read={read} onDone={() => field.current?.focus()} />;
  return (
    <section className="chat shared" aria-labelledby="shared-heading">
      <h1 id="shared-heading" className="sr-only">
        {chat.title}
      </h1>
      <Head open={open} read={read} onGone={() => field.current?.focus()} />
      {/* Reversed, so the newest line stays in view as one comes. */}
      <div
        className="thread"
        role="log"
        aria-label="Messages"
        aria-live={left ? "off" : undefined}
        ref={list}
      >
        <div className="thread-lines">
          {!messages.length && !going.length && <Empty>Nothing has been said yet.</Empty>}
          {said}
          {/* Not told as it goes: it is as it stands there. */}
          <div className="shared-going" aria-live="off">
            {going
              .filter(({ key }) => !keys.has(key))
              .map(({ key, text, asks }) => {
                const mate = people.find(({ id }) => id === asks);
                const note = mate && <Asks mate={mate} now={mate} />;
                return <Mine key={key} text={text} note={note} going />;
              })}
          </div>
          {!isCovered && mine}
        </div>
      </div>
      <MessageBox
        above={
          <div className="chat-foot">
            {isCovered && mine}
            {notSent && <Notice role="alert">{notSent.why}</Notice>}
            {notReached && <Notice role="alert">Could not reach your agent. Try again.</Notice>}
          </div>
        }
      >
        <Composer
          box={field}
          hint={hint}
          short={short}
          whom={{ agent: { name: "Your agent", character: agentLook(faces, person, person) } }}
          seat={<To people={people} to={asked} onPick={(id) => note({ to: id })} />}
          draft={draft}
          onDraft={(text) => box.put(() => ({ draft: text }))}
          files={[]}
          onSend={send}
          canStop={false}
          blocked={false}
        />
      </MessageBox>
    </section>
  );
}

/** Who the next message is for: everyone, or somebody's agent. */
function To(props: { people: readonly Mate[]; to?: Mate; onPick: (id: string) => void }) {
  const { person } = useShared();
  const agentOf = ({ id, name }: Mate) => (id === person ? "Your agent" : `${name}’s agent`);
  const now = props.to ? agentOf(props.to) : "Everyone";
  const button = useRef<HTMLButtonElement>(null);
  const own = props.people.filter(({ id }) => id === person);
  const others = props.people.filter(({ id }) => id !== person);
  return (
    <Menu
      label="Who this is for"
      side="top"
      width={212}
      back={() => backToWords(button.current)}
      trigger={
        <button type="button" ref={button} className="composer-seat" aria-label={`To: ${now}`}>
          {now}
          <Icon name="chevron" size={11} />
        </button>
      }
      items={[
        { id: "", name: "Everyone", picked: !props.to, onPick: () => props.onPick("") },
        ...[...own, ...others].map((mate) => ({
          id: mate.id,
          name: mate.id === person ? "Your agent, in private" : agentOf(mate),
          picked: mate.id === props.to?.id,
          onPick: () => props.onPick(mate.id),
        })),
      ]}
    />
  );
}

/** What the person can do about who is in it. */
function Head(props: { open: OpenShared; read: () => void; onGone: () => void }) {
  const { open, read } = props;
  const { chat, people } = open;
  const { person, refresh } = useShared();
  // Its button goes once nobody is left to invite.
  const kept = useFocusKept(props.onGone);
  const navigate = useNavigate();
  const [asked, setAsked] = useState<{ id: string; name: string }>();
  const [failed, setFailed] = useState<string>();
  const starts = chat.startedBy === person;
  const run = (act: Promise<unknown>, why: string) => {
    setFailed(undefined);
    act.then(read, () => setFailed(`${why} Try again.`));
  };
  const others = people.filter(({ id }) => id !== person);
  const rail = usePlace("rail");
  const invite = starts && (
    <LetIn
      label="Invite"
      inside={people.map(({ id }) => id)}
      facts={[
        ["They see", "Everything said here so far, by everyone."],
        ["Stays private", "What each one's agent read, and its steps."],
      ]}
      trigger={
        <IconButton
          label="Invite a teammate"
          title="Invite"
          icon="person-add"
          {...(rail
            ? { size: 40, iconSize: 19, pen: 1.9, tip: "left" }
            : { kind: "frost", tip: "bottom" })}
        />
      }
      onYes={(id, name) => run(letIn(chat.id, id), `Could not let ${name} in.`)}
    />
  );
  return (
    <div className="shared-head" {...kept}>
      <ul className="sr-only" aria-label="In this chat">
        {people.map(({ id, name, here }) => (
          <li key={id}>
            {id === person ? "You" : name}
            {!here && id !== person && " away"}
          </li>
        ))}
      </ul>
      {rail && invite && createPortal(invite, rail)}
      <RowEnd>
        <div className="shared-more" {...kept}>
          {!rail && invite}
          <Menu
            label="More for this chat"
            width={220}
            side="bottom"
            trigger={
              <IconButton
                label="More for this chat"
                title="Who is here, and leaving"
                icon="more"
                kind="frost"
                tip={false}
              />
            }
            items={[
              ...(starts ? others : []).map((mate) => ({
                id: mate.id,
                name: `Take ${mate.name} out`,
                more: mate.here ? "Here" : "Away",
                onPick: () => setAsked(mate),
              })),
              {
                id: "leave",
                name: "Leave this chat",
                icon: "sign-out" as const,
                ruleAbove: starts && others.length > 0,
                onPick: () => setAsked({ id: person, name: "" }),
              },
            ]}
          />
        </div>
      </RowEnd>
      {failed && <Notice role="alert">{failed}</Notice>}
      {asked?.id === person && (
        <Question
          title="Leave this chat?"
          facts={[
            [
              "Gone for you",
              "All of it. You can't open it any more, not even what was said before.",
            ],
            ["Stays", "What you and your agent said, for the others."],
            ...(starts ? [["After you", "Nobody can be let in or taken out."] as const] : []),
          ]}
          no="Stay"
          yes="Leave"
          danger
          onNo={() => setAsked(undefined)}
          onYes={() => {
            setAsked(undefined);
            const left = takeOut(chat.id, person).then(() => {
              refresh();
              return navigate({ to: "/" });
            });
            left.catch(() => setFailed("Could not leave. Try again."));
          }}
        />
      )}
      {asked && asked.id !== person && (
        <Question
          title={`Take ${asked.name} out?`}
          facts={[
            ["Gone for them", "All of it, also what was said before."],
            ["Stays", "What they and their agent said, for the others."],
          ]}
          no="Keep them"
          yes={`Take ${asked.name} out`}
          onNo={() => setAsked(undefined)}
          onYes={() => {
            setAsked(undefined);
            run(takeOut(chat.id, asked.id), `Could not take ${asked.name} out.`);
          }}
        />
      )}
    </div>
  );
}

/** Whose agent a message asks. It starts on their own press alone, so that is what it waits for. */
function Asks({
  mate,
  now,
  isOver,
}: {
  mate: { id: string; name: string };
  now?: Mate;
  isOver?: boolean;
}) {
  const { person } = useShared();
  const isMine = mate.id === person;
  const whose = isMine ? "your agent" : `${mate.name}’s agent`;
  if (isOver || !now) return <p className="shared-note">Asked {whose}</p>;
  return (
    <p className="shared-note">
      Asks {whose}
      {!isMine &&
        (now.here
          ? `. ${mate.name} decides what it sends.`
          : `. ${mate.name} is away, and sees it when they are back.`)}
    </p>
  );
}

const Mine = ({ text, note, going }: { text: string; note?: ReactNode; going?: boolean }) => (
  <article className="message" data-role="user">
    <span className="sr-only">You </span>
    <p className="message-mine selectable">{text}</p>
    {note}
    {going && <span className="shared-note"> Sending</span>}
  </article>
);

/** One message. A run of the same one's says who it is only once, but always to a screen reader. */
function Said(props: {
  message: SharedMessage;
  before?: SharedMessage;
  dates: ReturnType<typeof datesIn>;
  note: ReactNode;
}) {
  const { person, faces } = useShared();
  const { message, before, dates, note } = props;
  const { name, byAgent, text } = message;
  const isMine = message.person === person;
  if (isMine && !byAgent) return <Mine text={text} note={note} />;
  const goesOn = before?.person === message.person && before.byAgent === byAgent;
  const when = Date.parse(message.at);
  return (
    <article className="message" data-role={byAgent ? "agent" : "mate"}>
      {!goesOn && (
        <span className="shared-face">
          {byAgent ? (
            <Mascot
              character={agentLook(faces, message.person, person)}
              state="Idle"
              size={32}
              whole
            />
          ) : (
            <Face id={message.person} name={name} size={32} />
          )}
        </span>
      )}
      <div className="shared-said">
        <header className={goesOn ? "sr-only" : "shared-by"}>
          <b>{byAgent ? (isMine ? "Your agent" : `${name}’s agent`) : name}</b>{" "}
          <time dateTime={message.at}>{dates.time(when)}</time>{" "}
        </header>
        {byAgent ? (
          <div className="message-body selectable">
            <AgentText text={text} />
          </div>
        ) : (
          <p className="message-theirs selectable">{text}</p>
        )}
        {note}
      </div>
    </article>
  );
}
