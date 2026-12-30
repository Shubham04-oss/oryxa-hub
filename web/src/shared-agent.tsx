// The person's own side of a shared chat: a teammate who asked their agent, how that agent stands, and
// its answer, which nobody else sees until they send it. Beta (ORY-430): the owner designs it later.
import { useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isCode } from "./data/auth.ts";
import { boxOf, heldIn, keepHeld, newChatId } from "./data/chats.ts";
import {
  type OpenShared,
  privateFor,
  type SharedMessage,
  type Standing,
  sendAnswer,
  standingIn,
} from "./data/shared.ts";
import { AgentText } from "./markdown.tsx";
import { oneAtATime, useShared } from "./shared.tsx";
import { Button, Mascot, Notice, useAgain, useHeld } from "./ui.tsx";

/** What a press on "Let it answer" sends, as the person's own words: so never a name or a word of others'. */
const LET_IT = "Answer what a teammate asked you in the chat.";

export const TOO_LONG = "That is too long to send. A message can have 40,000 characters.";

/** How their agent stands for that chat, read again as the hub says that it changed; unset until it is known. */
export function useStanding(chat: string, hasOne: boolean): [Standing | undefined, () => void] {
  const { listen } = useShared();
  const [standing, setStanding] = useState<Standing>();
  const [failed, setFailed] = useState(false);
  const read = useMemo(
    () =>
      oneAtATime(() =>
        standingIn(chat).then(
          (now) => {
            setStanding(now);
            setFailed(false);
          },
          // The chat goes on without it.
          () => setFailed(true),
        ),
      ),
    [chat],
  );
  useEffect(() => {
    if (!hasOne) return;
    read();
    return listen(chat, read);
  }, [chat, hasOne, read, listen]);
  useAgain(failed, read);
  return [standing, read];
}

/** Gives their own agent a message in its private chat, and goes there: that page sends it as it opens. */
export function useAskOwn(chat: OpenShared["chat"]): (text: string) => Promise<void> {
  const { person } = useShared();
  const navigate = useNavigate();
  return async (text) => {
    const id = await privateFor(chat);
    const message = { id: newChatId(), at: new Date().toISOString(), text, files: [] };
    keepHeld(person, id, [...heldIn(person, id), message]);
    await navigate({ to: "/chat/$id", params: { id } });
  };
}

/** The last thing that each one said, or their agent did: what asked them before that waits no more. */
export const lastOf = (messages: readonly SharedMessage[]): ReadonlyMap<string, number> =>
  new Map(messages.map(({ person, n }) => [person, n]));

/** What the person has to know or do before they write, over the box. */
export function MySide(props: { open: OpenShared; read: () => void; onDone: () => void }) {
  const { chat, messages } = props.open;
  const { person } = useShared();
  const [standing, look] = useStanding(chat.id, !!chat.agent);
  const [putOff, setPutOff] = useState<string>();
  const since = lastOf(messages).get(person) ?? 0;
  const asking = messages.filter(({ asks, n }) => asks?.id === person && n > since);
  const state = standing?.state ?? "idle";
  // On it already, or done with it: only what came after that asks again.
  const knows = state === "idle" || state === "stopped" ? 0 : (standing?.heard ?? 0);
  const names = [...new Set(asking.filter(({ n }) => n > knows).map(({ name }) => name))];
  const draft = standing?.state === "draft" && standing.turn !== putOff ? standing : undefined;
  return (
    <>
      <p className="sr-only" role="status">
        {draft && "Your agent's answer is here. Only you see it until you send it."}
      </p>
      {names.length > 0 && <Asked chat={chat} names={names} />}
      {standing?.conversation && state in STANDS && (
        <Stands conversation={standing.conversation} {...STANDS[state as keyof typeof STANDS]} />
      )}
      {draft?.conversation && (
        <Draft
          key={draft.turn}
          chat={chat.id}
          answer={{ ...draft, conversation: draft.conversation }}
          onSent={() => {
            props.read();
            look();
            props.onDone();
          }}
          onLater={() => {
            setPutOff(draft.turn);
            props.onDone();
          }}
        />
      )}
    </>
  );
}

const STANDS = {
  working: { says: "Your agent is working, where only you see it.", go: "See it work" },
  asks: { says: "Your agent waits for your answer.", go: "Answer it" },
  stopped: {
    says: "Your agent stopped before it had an answer, so there is nothing to send.",
    go: "Open its chat",
  },
};

function Stands(props: { conversation: string; says: string; go: string }) {
  const navigate = useNavigate();
  const onPick = () => void navigate({ to: "/chat/$id", params: { id: props.conversation } });
  return <Notice quiet={{ label: props.go, onPick }}>{props.says}</Notice>;
}

/** A card in the look of those that ask in a private chat. */
function Card(props: { title: string; line: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section className="ask" aria-labelledby={titleId} {...useHeld()}>
      <div className="ask-head">
        <Mascot character={0} state="Idle" size={30} />
        <div className="ask-words">
          <h2 id={titleId}>{props.title}</h2>
          <p>{props.line}</p>
        </div>
      </div>
      {props.children}
    </section>
  );
}

/** Teammates asked the person's agent, which starts on the person's own press and on nothing else. */
function Asked({ chat, names }: { chat: OpenShared["chat"]; names: readonly string[] }) {
  const ask = useAskOwn(chat);
  const [state, setState] = useState<"busy" | "failed">();
  const who = new Intl.ListFormat("en").format(names);
  return (
    <Card
      title={`${who} asked your agent`}
      line="It reads this chat and answers you in private. Nobody else sees that until you send it."
    >
      <div className="ask-buttons">
        <Button
          kind="do"
          waiting={state === "busy"}
          onClick={() => {
            setState("busy");
            ask(LET_IT).catch(() => setState("failed"));
          }}
        >
          Let it answer
        </Button>
      </div>
      {state === "failed" && (
        <p className="error" role="alert">
          Could not reach your agent. Try again.
        </p>
      )}
    </Card>
  );
}

/** What their agent answered them, to read, change and send. */
function Draft(props: {
  chat: string;
  answer: { conversation: string; turn: string; text: string };
  onSent: () => void;
  onLater: () => void;
}) {
  const { conversation, turn, text } = props.answer;
  const { person } = useShared();
  // Kept while the person looks at another page; empty until they change something.
  const [box] = useState(() => boxOf(person, `answer:${conversation}:${turn}`, false));
  const { draft } = useSyncExternalStore(box.listen, box.now, box.now);
  const [changing, setChanging] = useState(draft !== "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (changing) field.current?.focus();
  }, [changing]);
  const words = draft.trim();
  const isChanged = changing && words !== text;
  const send = () => {
    setBusy(true);
    setFailed(undefined);
    // Words that are not the agent's own go out under the person's name: the hub decides that
    // (`sendAnswer`, agent/lib/shared-chat.ts), and the card says so. The owner has yet to confirm it.
    sendAnswer(props.chat, { conversation, turn, ...(isChanged && { text: words }) }).then(
      props.onSent,
      (error) => {
        setBusy(false);
        setFailed(
          isCode(error, "no_whole_answer")
            ? "This answer can't be sent any more."
            : isCode(error, "invalid_message")
              ? TOO_LONG
              : "Could not send it. Try again.",
        );
      },
    );
  };
  return (
    <Card
      title="Your agent's answer"
      line={
        changing
          ? "Changed, it goes out under your name, not your agent's."
          : "Only you see it until you send it."
      }
    >
      {changing ? (
        <textarea
          ref={field}
          className="shared-answer"
          aria-label="The answer, to change"
          value={draft}
          onChange={(event) => box.put(() => ({ draft: event.target.value }))}
        />
      ) : (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset is for fields, and this holds none.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys scroll what has the keyboard.
        <div className="shared-answer" role="group" aria-label="The answer" tabIndex={0}>
          <AgentText text={text} />
        </div>
      )}
      <div className="ask-buttons">
        <Button kind="do" waiting={busy || (changing && !words)} onClick={send}>
          Send to everyone
        </Button>
        {changing ? (
          <Button
            onClick={() => {
              box.put(() => ({ draft: "" }));
              setChanging(false);
            }}
          >
            Undo changes
          </Button>
        ) : (
          <Button
            onClick={() => {
              box.put(() => ({ draft: text }));
              setChanging(true);
            }}
          >
            Change
          </Button>
        )}
        <Button onClick={props.onLater}>Not now</Button>
      </div>
      {failed && (
        <p className="error" role="alert">
          {failed}
        </p>
      )}
    </Card>
  );
}
