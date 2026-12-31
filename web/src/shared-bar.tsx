// The line over a conversation of the person's own: the way to let a teammate into it, or, where their
// agent works for a shared chat, that it is private and the way back.
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isCode } from "./data/auth.ts";
import { newChatId } from "./data/chats.ts";
import { beginShared, letIn, type SharedChat } from "./data/shared.ts";
import { SearchMenu } from "./menu.tsx";
import { usePanel } from "./panel.tsx";
import { Question } from "./question.tsx";
import { useShared } from "./shared.tsx";
import { useStanding } from "./shared-agent.tsx";
import { Button, IconButton, Notice } from "./ui.tsx";

type Facts = readonly (readonly [string, string])[];

/** Picks a teammate who is not `inside` yet, says what they will see, and lets them in on a yes. */
export function LetIn(props: {
  label: string;
  inside: readonly string[];
  facts: Facts;
  /** What opens it, in place of the button with the label. */
  trigger?: ReactElement;
  /** A yes is on its way. */
  busy?: boolean;
  onYes(person: string, name: string): void;
}) {
  const { person, team, faces } = useShared();
  const [asked, setAsked] = useState<{ id: string; name: string }>();
  const mates = (team ?? [])
    .filter(({ id }) => id !== person && !props.inside.includes(id))
    .map(({ id }) => ({ id, name: faces.get(id)?.name ?? "" }));
  if (!mates.length) return null;
  const trigger: ReactElement = props.trigger ?? (
    <Button small waiting={props.busy}>
      {props.busy ? "Sharing…" : props.label}
    </Button>
  );
  return (
    <>
      <SearchMenu
        label="Teammates"
        trigger={trigger}
        items={mates}
        value=""
        onPick={(id) => setAsked(mates.find((mate) => mate.id === id))}
        width={232}
        side={props.trigger ? "top" : "bottom"}
      />
      {asked && (
        <Question
          title={`Let ${asked.name} into this chat?`}
          facts={props.facts}
          no="Not now"
          yes={`Let ${asked.name} in`}
          onNo={() => setAsked(undefined)}
          onYes={() => {
            setAsked(undefined);
            props.onYes(asked.id, asked.name);
          }}
        />
      )}
    </>
  );
}

/** What the notice says before a chat of their own is shared for the first time. */
const SHARES: Facts = [
  [
    "They see",
    "Everything said here: what you asked, and your agent's answers, which may quote your email or files.",
  ],
  ["Stays yours", "What your agent read, its steps and your files."],
  ["After that", "Your agent works for the chat here, where only you see it."],
];

const whyNot = (error: unknown) =>
  isCode(error, "still_writing")
    ? "Your agent is still writing. Try again when it is done."
    : isCode(error, "brief_not_shared")
      ? "Your brief is in this chat, and it stays yours. Start a new one to share."
      : isCode(error, "already_shared")
        ? "This chat was shared before. Start a new one to share."
        : isCode(error, "main_not_shared")
          ? "This is your main chat, and it stays yours. Start a new one to share."
          : "Could not share this chat. Try again.";

export function SharedBar({ chatId }: { chatId?: string }) {
  return chatId ? <Bar key={chatId} chatId={chatId} /> : null;
}

function Bar({ chatId }: { chatId: string }) {
  const { on, chats, isListed, refresh } = useShared();
  const navigate = useNavigate();
  // One for this conversation, so that trying again makes no second chat.
  const id = useRef(newChatId());
  const [busy, setBusy] = useState(false);
  /** `begun` when it is shared all the same. */
  const [failed, setFailed] = useState<{ says: string; begun?: true }>();
  const isHere = useRef(false);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  const share = async (mate: string, name: string) => {
    setFailed(undefined);
    setBusy(true);
    try {
      await beginShared(id.current, chatId);
      await letIn(id.current, mate).then(
        // They may have gone elsewhere meanwhile, and the list has it.
        () => {
          if (isHere.current) void navigate({ to: "/shared/$id", params: { id: id.current } });
        },
        () =>
          setFailed({
            says: `Could not let ${name} in. Open the chat and invite them there.`,
            begun: true,
          }),
      );
    } catch (error) {
      setFailed({ says: whyNot(error) });
    }
    setBusy(false);
    refresh();
  };
  const { rail } = usePanel().slots;
  if (!on || !chats) return null;
  const chat = chats.find(({ agent }) => agent === chatId);
  if (!chat && !isListed(chatId)) return null;
  const says = failed && (failed.begun || !chat) && <Notice role="alert">{failed.says}</Notice>;
  if (chat)
    return (
      <div className="shared-bar">
        {says}
        <Private key={chat.id} chat={chat} />
      </div>
    );
  const invite = (
    <LetIn
      label="Invite a teammate"
      inside={[]}
      facts={SHARES}
      busy={busy}
      // At the foot of the strip of tools, and over the chat in a window too small for that.
      trigger={
        rail ? (
          <IconButton
            label="Invite a teammate"
            title="Invite"
            icon="person-add"
            size={40}
            iconSize={19}
            pen={1.9}
            tip="left"
            disabled={busy}
          />
        ) : undefined
      }
      onYes={(mate, name) => void share(mate, name)}
    />
  );
  return (
    <>
      {(says || !rail) && (
        <div className="shared-bar">
          {says}
          {!rail && invite}
        </div>
      )}
      {rail && createPortal(invite, rail)}
    </>
  );
}

/** Over the private chat in which their agent works for a shared one. */
function Private({ chat }: { chat: SharedChat }) {
  const [standing] = useStanding(chat.id, true);
  const isReady = standing?.state === "draft";
  return (
    <>
      <p className="shared-private">
        Only you see this.{" "}
        {isReady
          ? `Your agent's answer is not in “${chat.title}” yet.`
          : `Your agent works here for “${chat.title}”.`}
      </p>
      <Link
        to="/shared/$id"
        params={{ id: chat.id }}
        className={`btn ${isReady ? "do" : "other"} small`}
      >
        {isReady ? "Read it and send" : "Open the chat"}
      </Link>
    </>
  );
}
