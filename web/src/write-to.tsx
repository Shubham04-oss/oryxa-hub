// The message box of a page that is about somebody: what is written there goes to them, in the chat that
// the person has with them. A teammate who is not there yet is asked to come by the same box.

import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import type { AgentView } from "./agents.tsx";
import { useSession } from "./auth.tsx";
import { asSent, useNamed } from "./cited.tsx";
import { Composer } from "./composer.tsx";
import { calledIn } from "./data/agents.ts";
import { isCode } from "./data/auth.ts";
import { boxOf, type Message, newChatId } from "./data/chats.ts";
import { answerIn, type OpenItem } from "./data/inbox.ts";
import { beginWith, sayShared } from "./data/shared.ts";
import { errorId, type InviteRole, sendInvitation, type TeamInvitation } from "./data/team.ts";
import { MessageBox, usePlan } from "./panel.tsx";
import { Segments } from "./parts/controls.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { say } from "./parts/toast.tsx";
import { KeptSeatPicker } from "./seat.tsx";
import { useShared } from "./shared.tsx";
import { NOT_TAKEN } from "./shared-agent.tsx";
import { useTabs } from "./tabs.tsx";
import {
  type AgentState,
  type Answer,
  type AnswerState,
  Button,
  IconButton,
  Notice,
} from "./ui.tsx";
import { useUnsent } from "./unsent.ts";
import { isEmail } from "./words.ts";

/** To one of their own agents: it goes on in the chat with that one. */
export function ToAgent({ agent }: { agent: AgentView }) {
  const { tell } = useTabs();
  return (
    <Writes
      kept={`agent:${agent.id}`}
      {...{ agent, hint: `Message ${calledIn(agent)}`, blocked: !agent.ready }}
      onSend={(message, clear) => {
        tell(agent, message);
        clear();
      }}
    />
  );
}

/**
 * To the agent that asks, about what it asks: words that can be the answer are, and any others are said in
 * the chat that asks, which opens. Key it by its item.
 */
export function ToAsker(props: {
  item: OpenItem;
  agent: AgentView;
  state?: AnswerState;
  onAnswer(answer: Answer): void;
}) {
  const { item, agent, state } = props;
  const { tell, tellIn } = useTabs();
  return (
    <Writes
      kept={`item:${item.id}`}
      {...{ agent, hint: "Or change it", pose: "Needs you" }}
      blocked={state === "sent" || state === "already"}
      waits={state === "sending"}
      onSend={(message, clear) => {
        const answer = message.files.length ? undefined : answerIn(item, message.text);
        // The words stay until it is gone, as they may not arrive.
        if (answer) return props.onAnswer(answer);
        if (item.conversationId) tellIn(item.conversationId, message);
        else tell(agent, message);
        clear();
      }}
    />
  );
}

/** The box itself. Its words are `kept` by that name while they look at another page, until they sign out. */
function Writes(props: {
  agent: AgentView;
  pose?: AgentState;
  kept: string;
  hint: string;
  blocked: boolean;
  waits?: boolean;
  onSend(message: Message, clear: () => void): void;
}) {
  const { agent } = props;
  const person = useSession().person?.id ?? "";
  const [box] = useState(() => boxOf(person, props.kept, false));
  const { draft, files } = useSyncExternalStore(box.listen, box.now, box.now);
  const field = useRef<HTMLTextAreaElement>(null);
  const named = useNamed(agent.id);
  return (
    <MessageBox>
      <Composer
        box={field}
        whom={{ agent, state: props.pose }}
        seat={<KeptSeatPicker person={person} />}
        hint={props.hint}
        draft={draft}
        onDraft={(text) => box.put(() => ({ draft: text }))}
        files={files}
        onAttach={(more) => box.put((now) => ({ files: [...now.files, ...more] }))}
        onRemove={(index) => box.put((now) => ({ files: now.files.filter((_, i) => i !== index) }))}
        onSend={() =>
          props.onSend({ text: asSent(draft.trim()), files }, () =>
            box.put(() => ({ draft: "", files: [] })),
          )
        }
        canStop={false}
        named={named}
        blocked={props.blocked}
        waits={props.waits}
      />
    </MessageBox>
  );
}

/** The box has no room for words of any length. */
const useNarrow = () => (usePlan()?.box?.w ?? 680) < 460;

/**
 * To a teammate, or to their agent, which answers once they let it. `chat` is the one that only the two are
 * in, and unset until that is known; where there is none the first message begins it, so that nobody else
 * reads what is meant for one.
 */
export function ToMate(props: {
  mate: { id: string; name: string };
  chat: string | null | undefined;
  whom: "mate" | "agent";
  onWhom(whom: "mate" | "agent"): void;
}) {
  const { mate, whom } = props;
  const { person, refresh } = useShared();
  const navigate = useNavigate();
  const [box] = useState(() => boxOf(person, `mate:${mate.id}`, false));
  const { draft } = useSyncExternalStore(box.listen, box.now, box.now);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  // The same for one that is tried again, so that it is not there twice.
  const going = useRef<{ id: string; conversation: string; key: string; as: string }>(undefined);
  const text = draft.trim();
  const isWaiting = busy || (!!text && props.chat === undefined);
  const isNarrow = useNarrow();
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!text || isWaiting) return;
    const as = `${whom} ${text}`;
    if (going.current?.as !== as)
      going.current = { id: newChatId(), conversation: newChatId(), key: newChatId(), as };
    const { key, ...ids } = going.current;
    setBusy(true);
    setFailed(undefined);
    try {
      const chat = props.chat ?? ids.id;
      if (!props.chat) await beginWith(mate.id, text, ids);
      await sayShared(chat, { key, text, ...(whom === "agent" && { asks: mate.id }) });
      box.put(() => ({ draft: "" }));
      refresh();
      await navigate({ to: "/shared/$id", params: { id: chat } });
    } catch (error) {
      setFailed(
        isCode(error, "invalid_message")
          ? NOT_TAKEN
          : `Could not send it to ${mate.name}. Try again.`,
      );
    }
    setBusy(false);
  };
  return (
    <MessageBox>
      <form
        className="write-to"
        data-narrow={isNarrow || undefined}
        aria-label={`Write to ${mate.name}`}
        onSubmit={send}
      >
        <Segments
          label="Whom it is for"
          size={48}
          value={whom}
          options={[
            { id: "mate", name: mate.name },
            { id: "agent", name: isNarrow ? "Agent" : `${mate.name}’s agent` },
          ]}
          onPick={props.onWhom}
        />
        <input
          aria-label="Message"
          spellCheck
          autoComplete="off"
          placeholder={
            whom === "agent"
              ? `Ask ${mate.name}’s agent. ${mate.name} lets it answer`
              : `Write to ${mate.name}`
          }
          value={draft}
          onChange={(event) => box.put(() => ({ draft: event.target.value }))}
        />
        <IconButton
          label="Send"
          icon="send"
          kind="do"
          size={48}
          iconSize={18}
          pen={2.4}
          type="submit"
          aria-disabled={isWaiting || undefined}
        />
        {failed && (
          <div className="write-says">
            <Notice role="alert">{failed}</Notice>
          </div>
        )}
      </form>
    </MessageBox>
  );
}

/** Asks somebody to come, and says what became of it. */
export function useInviting(onInvited: (invitation: TeamInvitation) => void) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ says: string; to?: string; settings?: true }>();
  const invite = (email: string, role?: InviteRole) => {
    if (busy || !isEmail(email)) return;
    setBusy(true);
    setFailed(undefined);
    sendInvitation(email.trim(), role)
      .then(
        ({ invitation, emailed }) => {
          onInvited(invitation);
          // At the foot of the window, as the card that asked them is gone.
          if (!emailed) say("They are invited, but the email did not go. Send it again.");
        },
        (error) =>
          setFailed(
            isCode(error, "already_member")
              ? { says: "They are on your team already." }
              : isCode(error, "invitation_exists")
                ? { says: "They are invited already.", to: errorId(error, "invitationId") }
                : isCode(error, "member_removed")
                  ? { says: "They were on your team before.", settings: true }
                  : isCode(error, "slow_down")
                    ? { says: "Too many invitations at once. Try again later." }
                    : isCode(error, "invalid_email")
                      ? { says: "That is no email address." }
                      : { says: "Could not send it. Try again." },
          ),
      )
      .finally(() => setBusy(false));
  };
  return { invite, busy, failed, forget: () => setFailed(undefined) };
}

/** The way to invite one more, where there is nobody to write to. */
export function ToInvite(props: {
  hint: string;
  onInvited: (invitation: TeamInvitation) => void;
  /** Shows one that is invited already. */
  onShow: (id: string) => void;
}) {
  const navigate = useNavigate();
  const person = useSession().person?.id;
  const [{ email }, put] = useUnsent(`${person} invites from the box`, () => ({ email: "" }));
  const { invite, busy, failed, forget } = useInviting((invitation) => {
    put({ email: "" });
    props.onInvited(invitation);
  });
  const { to } = failed ?? {};
  const isNarrow = useNarrow();
  return (
    <MessageBox>
      <form
        className="write-to"
        aria-label="Invite a teammate"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          invite(email);
        }}
      >
        <span className="write-icon">
          <Drawing name="mail" size={20} pen={2.27} plain />
        </span>
        <input
          type="email"
          aria-label="Their work email"
          placeholder={isNarrow ? "Their work email" : props.hint}
          autoComplete="off"
          value={email}
          onChange={(event) => {
            put({ email: event.target.value });
            forget();
          }}
        />
        <Button kind="do" size={48} type="submit" waiting={busy || !isEmail(email)}>
          Invite
        </Button>
        {failed && (
          <div className="write-says">
            <Notice
              role="alert"
              quiet={
                failed.settings
                  ? {
                      label: "Let them back in",
                      onPick: () => void navigate({ to: "/settings", search: { tab: "team" } }),
                    }
                  : to
                    ? { label: "Show it", onPick: () => props.onShow(to) }
                    : undefined
              }
            >
              {failed.says}
            </Notice>
          </div>
        )}
      </form>
    </MessageBox>
  );
}
