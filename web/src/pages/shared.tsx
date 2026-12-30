// A chat that people share: who is in it, what each of them and their agents said, and a box to write
// to them all. Beta (ORY-430): the owner designs it later.
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Composer } from "../composer.tsx";
import { isCode } from "../data/auth.ts";
import { boxOf, newChatId, putBack } from "../data/chats.ts";
import { useTimeZone } from "../data/frame.ts";
import { datesIn } from "../data/settings.ts";
import {
  letIn,
  type OpenShared,
  readShared,
  type SharedMessage,
  sayShared,
  takeOut,
} from "../data/shared.ts";
import { AgentText } from "../markdown.tsx";
import { Menu } from "../menu.tsx";
import { Question } from "../question.tsx";
import { Face, oneAtATime, useShared } from "../shared.tsx";
import { LetIn } from "../shared-bar.tsx";
import {
  Empty,
  IconButton,
  type Load,
  Loaded,
  Mascot,
  NotAvailable,
  Notice,
  useAgain,
} from "../ui.tsx";

/** One that the hub has not been seen to have yet. */
type Going = {
  key: string;
  text: string;
  /** The newest message that was here as it went. */
  after: number;
  /** Its own place, once the hub has said so. */
  n?: number;
};

export function SharedPage({ id }: { id: string }) {
  return <Open key={id} id={id} />;
}

function Open({ id }: { id: string }) {
  const { listen } = useShared();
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
        setOut(undefined);
        setFailed(false);
      } catch (error) {
        const gone = isCode(error, "shared_chat_not_found");
        if (gone) {
          setOut((was) => was ?? (had ? "now" : "never"));
          had = undefined;
        } else if (error instanceof NotAvailable) setLoad({ state: "not-available" });
        // What is here stays, and is read on from as soon as the hub answers.
        else setLoad((was) => (was.state === "ready" ? was : { state: "unreachable" }));
        setFailed(!gone && !(error instanceof NotAvailable));
      }
    });
  }, [id]);
  useEffect(() => {
    read();
    return listen(id, read);
  }, [id, read, listen]);
  useAgain(failed, read);
  if (load.state === "ready" && !out) return <SharedChat open={load.data} read={read} />;
  return (
    <section className="chat" data-alone>
      {out ? (
        <Notice role="alert" loud={{ label: "New chat", onPick: () => void navigate({ to: "/" }) }}>
          {out === "now" ? "You are no longer in this chat." : "You are not in this chat."}
        </Notice>
      ) : (
        <Loaded load={load} retry={read}>
          {() => null}
        </Loaded>
      )}
    </section>
  );
}

function SharedChat({ open, read }: { open: OpenShared; read: () => void }) {
  const { chat, messages } = open;
  const { person } = useShared();
  const last = messages.at(-1)?.n ?? 0;
  const zone = useTimeZone();
  const dates = useMemo(() => datesIn(zone), [zone]);
  const [box] = useState(() => boxOf(person, `shared:${chat.id}`, false));
  const { draft } = useSyncExternalStore(box.listen, box.now, box.now);
  const field = useRef<HTMLTextAreaElement>(null);
  const [going, setGoing] = useState<readonly Going[]>([]);
  const [notSent, setNotSent] = useState<{ key: string; text: string; why: string }>();
  // Word of one can come before the hub's own answer to it.
  const isHere = ({ n, text, after }: Going) =>
    (n && n <= last) ||
    messages.some((m) => m.n > after && m.person === person && !m.byAgent && m.text === text);

  const send = () => {
    const text = draft.trim();
    // The same words again are the same message: the hub may have had it.
    const key = notSent?.text === text ? notSent.key : newChatId();
    const drop = (now: readonly Going[]) => now.filter((one) => one.key !== key);
    setNotSent(undefined);
    setGoing((now) => [...drop(now), { key, text, after: last }]);
    box.put(() => ({ draft: "" }));
    sayShared(chat.id, { key, text }).then(
      (n) => {
        setGoing((now) => now.map((one) => (one.key === key ? { ...one, n } : one)));
        read();
      },
      (error) => {
        setGoing(drop);
        putBack(box, [{ text, files: [] }]);
        setNotSent({
          ...{ key, text },
          why: isCode(error, "invalid_message")
            ? "That is too long to send. A message can have 40,000 characters."
            : "Could not send it. Try again.",
        });
        // Out of it, the page says so.
        read();
      },
    );
  };
  return (
    <section className="chat shared" aria-labelledby="shared-heading">
      <h1 id="shared-heading" className="sr-only">
        {chat.title}
      </h1>
      <Head open={open} read={read} />
      {/* Reversed, so the newest line stays in view as one comes. */}
      <div className="thread" role="log" aria-label="Messages">
        <div className="thread-lines">
          {!messages.length && !going.length && <Empty>Nothing has been said yet.</Empty>}
          {messages.map((message, index) => (
            <Said key={message.n} message={message} before={messages[index - 1]} dates={dates} />
          ))}
          {going
            .filter((one) => !isHere(one))
            .map(({ key, text }) => (
              <Mine key={key} text={text} going />
            ))}
        </div>
      </div>
      <div className="chat-foot">
        {notSent && <Notice role="alert">{notSent.why}</Notice>}
        <Composer
          box={field}
          hint="Message everyone here"
          draft={draft}
          onDraft={(text) => box.put(() => ({ draft: text }))}
          files={[]}
          onSend={send}
          canStop={false}
          blocked={false}
        />
      </div>
    </section>
  );
}

/** Who is in it, and what the person can do about that. */
function Head({ open: { chat, people }, read }: { open: OpenShared; read: () => void }) {
  const { person, refresh } = useShared();
  const navigate = useNavigate();
  const [asked, setAsked] = useState<{ id: string; name: string }>();
  const [failed, setFailed] = useState<string>();
  const starts = chat.startedBy === person;
  const run = (act: Promise<unknown>, why: string) => {
    setFailed(undefined);
    act.then(read, () => setFailed(`${why} Try again.`));
  };
  const others = people.filter(({ id }) => id !== person);
  return (
    <header className="shared-head">
      <ul className="shared-people" aria-label="In this chat">
        {people.map(({ id, name, here }) => (
          <li key={id} data-away={!here || undefined}>
            <Face id={id} name={name} />
            <span className="trunc">{id === person ? "You" : name}</span>
            {!here && id !== person && <span className="shared-away"> away</span>}
          </li>
        ))}
      </ul>
      {starts && (
        <LetIn
          label="Invite"
          inside={people.map(({ id }) => id)}
          facts={[
            ["They see", "Everything said here so far, by everyone."],
            ["Stays private", "What each one's agent read, and its steps."],
          ]}
          onYes={(id, name) => run(letIn(chat.id, id), `Could not let ${name} in.`)}
        />
      )}
      <Menu
        label="More for this chat"
        width={200}
        trigger={<IconButton label="More for this chat" title="More" icon="more" />}
        items={[
          ...(starts ? others : []).map((mate) => ({
            id: mate.id,
            name: `Take ${mate.name} out`,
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
    </header>
  );
}

const Mine = ({ text, going }: { text: string; going?: boolean }) => (
  <article className="message" data-role="user">
    <span className="sr-only">You </span>
    <p className="message-mine">{text}</p>
    {going && <span className="caption"> Sending</span>}
  </article>
);

/** One message. A run of the same one's says who it is only once, but always to a screen reader. */
function Said(props: {
  message: SharedMessage;
  before?: SharedMessage;
  dates: ReturnType<typeof datesIn>;
}) {
  const { person } = useShared();
  const { message, before, dates } = props;
  const { name, byAgent, text } = message;
  const isMine = message.person === person;
  if (isMine && !byAgent) return <Mine text={text} />;
  const goesOn = before?.person === message.person && before.byAgent === byAgent;
  const when = Date.parse(message.at);
  return (
    <article className="message" data-role={byAgent ? "agent" : "mate"}>
      <header className={goesOn ? "sr-only" : "said-by"}>
        {!goesOn &&
          (byAgent ? (
            <Mascot character={0} state="Idle" size={22} />
          ) : (
            <Face id={message.person} name={name} />
          ))}{" "}
        <b>{byAgent ? (isMine ? "Your agent" : `${name}'s agent`) : name}</b>{" "}
        <time dateTime={message.at} title={dates.when(when)}>
          {dates.time(when)}
        </time>{" "}
      </header>
      {byAgent ? (
        <div className="message-body">
          <AgentText text={text} />
        </div>
      ) : (
        <p className="message-theirs">{text}</p>
      )}
    </article>
  );
}
