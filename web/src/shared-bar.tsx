// The line over a conversation of the person's own: the way to let a teammate into it, or, where their
// agent works for a shared chat, that it is private and the way back.
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useRef, useState } from "react";
import { isCode } from "./data/auth.ts";
import { newChatId } from "./data/chats.ts";
import { beginShared, letIn } from "./data/shared.ts";
import { SearchMenu } from "./menu.tsx";
import { memberDisplayName } from "./pages/team.tsx";
import { Question } from "./question.tsx";
import { useShared } from "./shared.tsx";
import { Button, Notice } from "./ui.tsx";

type Facts = readonly (readonly [string, string])[];

/** Picks a teammate who is not `inside` yet, says what they will see, and lets them in on a yes. */
export function LetIn(props: {
  label: string;
  inside: readonly string[];
  facts: Facts;
  onYes(person: string, name: string): void;
}) {
  const { person, team } = useShared();
  const [asked, setAsked] = useState<{ id: string; name: string }>();
  const mates = (team ?? [])
    .filter(({ id }) => id !== person && !props.inside.includes(id))
    .map((mate) => ({ id: mate.id, name: memberDisplayName(mate) }));
  if (!mates.length) return null;
  const trigger: ReactElement = <Button small>{props.label}</Button>;
  return (
    <>
      <SearchMenu
        label="Teammates"
        trigger={trigger}
        items={mates}
        value=""
        onPick={(id) => setAsked(mates.find((mate) => mate.id === id))}
        width={232}
        side="bottom"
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
      : "Could not share this chat. Try again.";

export function SharedBar({ chatId }: { chatId?: string }) {
  return chatId ? <Bar key={chatId} chatId={chatId} /> : null;
}

function Bar({ chatId }: { chatId: string }) {
  const { on, chats, isListed, refresh } = useShared();
  const navigate = useNavigate();
  // One for this conversation, so that trying again makes no second chat.
  const id = useRef(newChatId());
  const [failed, setFailed] = useState<string>();
  const share = async (mate: string, name: string) => {
    setFailed(undefined);
    try {
      await beginShared(id.current, chatId);
    } catch (error) {
      return setFailed(whyNot(error));
    }
    refresh();
    try {
      await letIn(id.current, mate);
    } catch {
      return setFailed(`Could not let ${name} in. Open the chat and invite them there.`);
    }
    await navigate({ to: "/shared/$id", params: { id: id.current } });
  };
  if (!on || !chats) return null;
  const chat = chats.find(({ agent }) => agent === chatId);
  if (!chat && !isListed(chatId)) return null;
  return (
    <div className="shared-bar">
      {failed && <Notice role="alert">{failed}</Notice>}
      {chat ? (
        <>
          <p className="shared-private">
            Only you see this. Your agent works here for “{chat.title}”.
          </p>
          <Link to="/shared/$id" params={{ id: chat.id }} className="btn other small">
            Open the chat
          </Link>
        </>
      ) : (
        <LetIn
          label="Invite a teammate"
          inside={[]}
          facts={SHARES}
          onYes={(mate, name) => void share(mate, name)}
        />
      )}
    </div>
  );
}
