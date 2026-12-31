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
import { type Box, boxOf, heldIn, isTheirs, keepHeld, newChatId, putBack } from "./data/chats.ts";
import {
  type OpenShared,
  privateFor,
  type SharedMessage,
  type Standing,
  sendAnswer,
  standingIn,
} from "./data/shared.ts";
import { AgentText } from "./markdown.tsx";
import { useFocusKept } from "./panel.tsx";
import { oneAtATime, useShared } from "./shared.tsx";
import { Button, Mascot, Notice, useAgain, useHeld } from "./ui.tsx";

/** What a press on "Let it answer" sends, as the person's own words: so never a name or a word of others'. */
export const LET_IT = "Answer what a teammate asked you in the chat.";

/** What the hub's `invalid_message` may mean. */
export const NOT_TAKEN =
  "That can't be sent. It has more than 40,000 characters, or some that are not text.";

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

/**
 * Gives their own agent a message in its private chat, and goes there: that page sends it as it opens.
 * `once` is for `LET_IT`: up to which message it is asked to answer, and up to which it was told of.
 */
export function useAskOwn(
  chat: OpenShared["chat"],
): (text: string, once?: { upTo: number; heard: number }) => Promise<void> {
  const { person } = useShared();
  const navigate = useNavigate();
  const [fresh] = useState(newChatId);
  return async (text, once) => {
    const id = await privateFor(chat, fresh);
    const box = boxOf(person, id, false);
    const { out, unsure } = box.now();
    const held = heldIn(person, id);
    const isSame = (one: { text: string }) => one.text === text;
    // One that was sent stays in `out` until that page is open again, long after it was heard.
    const isOnWay =
      once &&
      once.heard < once.upTo &&
      once.upTo <= (box.letUpTo ?? 0) &&
      [...out, ...unsure].some(({ message }) => isSame(message));
    const isThere = isOnWay || (once && held.some((one) => isSame(one) && !isTheirs(one)));
    if (!isThere) {
      // Tried again, it is not in the box as well.
      if (isSame({ text: box.now().draft })) box.put(() => ({ draft: "" }));
      // One that did not go keeps that page from sending any other, so those are in its box again.
      putBack(
        box,
        held.filter((one) => isTheirs(one) && !isSame(one)),
      );
      const message = { id: newChatId(), at: new Date().toISOString(), text, files: [] };
      const waits = held.filter((one) => !isTheirs(one));
      keepHeld(person, id, [...waits, message]);
      if (!heldIn(person, id).some((one) => one.id === message.id)) {
        // What waited there went as well, to make room.
        keepHeld(person, id, waits);
        throw new Error("no room for it");
      }
    }
    if (once) box.letUpTo = once.upTo;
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
  /** The answers that they put off, or sent. */
  const [putOff, setPutOff] = useState<readonly string[]>([]);
  /** The last message that was there as they put its asking off. */
  const [askedLater, setAskedLater] = useState(0);
  const since = lastOf(messages).get(person) ?? 0;
  const asking = messages.filter(({ asks, n }) => asks?.id === person && n > since);
  const state = standing?.state ?? "idle";
  // On it already, or done with it: only what came after that asks again.
  const heard = state === "idle" || state === "stopped" ? 0 : (standing?.heard ?? 0);
  const knows = Math.max(heard, askedLater);
  const names = [...new Set(asking.filter(({ n }) => n > knows).map(({ name }) => name))];
  const isKnown = !chat.agent || !!standing;
  const isOver = !names.length;
  // Pressed while their agent was off, it waits in this tab: not for longer than somebody waits for it.
  // ponytail: only while this page is open here. Answered from another window, it still goes, once.
  useEffect(() => {
    const held = chat.agent && isOver ? heldIn(person, chat.agent) : [];
    const rest = held.filter(({ text }) => text !== LET_IT);
    if (chat.agent && rest.length < held.length) keepHeld(person, chat.agent, rest);
  }, [person, chat.agent, isOver]);
  // Outlives this page, and whatever their agent does next: what they changed is theirs.
  const [box] = useState(() => boxOf(person, `answer:${chat.id}`, false));
  useSyncExternalStore(box.listen, box.now, box.now);
  const conversation = standing?.conversation;
  const latest =
    standing?.state === "draft" && conversation ? { ...standing, conversation } : undefined;
  const changed = box.answer?.isTouched ? box.answer : undefined;
  const answer = changed ?? latest;
  // Another one brings back what they changed, too: it says that there is one.
  const draft = putOff.includes((latest ?? answer)?.turn ?? "") ? undefined : answer;
  const isOld = !!draft && !!latest && latest.turn !== draft.turn;
  const done = (...turns: (string | undefined)[]) =>
    setPutOff((had) => [...had, ...turns.filter((turn) => turn !== undefined)]);
  // Its buttons go as they are pressed, and a card with what the person is in.
  const kept = useFocusKept(props.onDone);
  return (
    <div className="shared-side" {...kept}>
      <p className="sr-only" role="status">
        {draft &&
          (isOld ? NEWER : "Your agent's answer is here. Only you see it until you send it.")}
      </p>
      {/* What their agent asked them would take the press for its answer. */}
      {isKnown && state !== "asks" && names.length > 0 && (
        <Asked
          chat={chat}
          names={names}
          once={{
            upTo: asking.at(-1)?.n ?? 0,
            // One that stopped is on its way no more, though the hub may take it for not heard.
            heard: state === "stopped" ? Number.POSITIVE_INFINITY : (standing?.heard ?? 0),
          }}
          onLater={() => setAskedLater(messages.at(-1)?.n ?? 0)}
        />
      )}
      {standing?.conversation && state in STANDS && (
        <Stands conversation={standing.conversation} {...STANDS[state as keyof typeof STANDS]} />
      )}
      {draft && (
        <Draft
          key={draft.turn}
          chat={chat.id}
          box={box}
          answer={draft}
          isOld={isOld}
          onSent={() => {
            done(draft.turn);
            props.read();
            look();
          }}
          onLater={() => done(draft.turn, latest?.turn)}
        />
      )}
    </div>
  );
}

const NEWER = "Your agent has a newer answer. Undo your changes to read it.";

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
function Asked(props: {
  chat: OpenShared["chat"];
  names: readonly string[];
  once: { upTo: number; heard: number };
  onLater: () => void;
}) {
  const ask = useAskOwn(props.chat);
  const [state, setState] = useState<"busy" | "failed">();
  const who = new Intl.ListFormat("en").format(props.names);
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
            ask(LET_IT, props.once).catch(() => setState("failed"));
          }}
        >
          Let it answer
        </Button>
        <Button onClick={props.onLater}>Not now</Button>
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
  /** Has the words while the person changes them. */
  box: Box;
  answer: NonNullable<Box["answer"]>;
  /** Their agent has written another one since. */
  isOld: boolean;
  onSent: () => void;
  onLater: () => void;
}) {
  const { box, answer } = props;
  const { conversation, turn, text } = answer;
  const { draft } = useSyncExternalStore(box.listen, box.now, box.now);
  const changing = box.answer?.turn === turn;
  const change = (now?: typeof answer) => {
    box.answer = now;
    box.put(() => ({ draft: now?.text ?? "" }));
  };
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
      () => {
        // They may have left meanwhile, come back and written more in it.
        if (box.now().draft.trim() === words) change();
        props.onSent();
      },
      (error) => {
        setBusy(false);
        setFailed(
          isCode(error, "no_whole_answer")
            ? "This answer can't be sent any more."
            : isCode(error, "invalid_message")
              ? NOT_TAKEN
              : isCode(error, "already_said")
                ? "This answer was sent already, without your last changes. Write a message to add them."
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
          ? `Changed, it goes out under your name, not your agent's.${props.isOld ? ` ${NEWER}` : ""}`
          : "Only you see it until you send it."
      }
    >
      {changing ? (
        <textarea
          spellCheck
          ref={field}
          className="shared-answer"
          aria-label="The answer, to change"
          value={draft}
          readOnly={busy}
          onChange={(event) => {
            box.answer = { ...answer, isTouched: true };
            box.put(() => ({ draft: event.target.value }));
          }}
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
          <Button onClick={() => change()}>Undo changes</Button>
        ) : (
          <Button onClick={() => change(answer)}>Change</Button>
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
