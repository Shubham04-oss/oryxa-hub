// The message box of a page that is about somebody: what is written there goes to them, in the chat that
// the person has with them. A teammate who is not there yet is asked to come by the same box.
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import type { AgentView } from "./agents.tsx";
import { useSession } from "./auth.tsx";
import { Composer } from "./composer.tsx";
import { isCode } from "./data/auth.ts";
import { boxOf, newChatId } from "./data/chats.ts";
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
import { Button, IconButton, Notice } from "./ui.tsx";

/** To one of their own agents: it goes on in the chat with that one. */
export function ToAgent({ agent }: { agent: AgentView }) {
  const person = useSession().person?.id ?? "";
  const { tell } = useTabs();
  // Kept while they look at another one, and gone when they sign out.
  const [box] = useState(() => boxOf(person, `agent:${agent.id}`, false));
  const { draft, files } = useSyncExternalStore(box.listen, box.now, box.now);
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <MessageBox>
      <Composer
        box={field}
        whom={{ agent }}
        seat={<KeptSeatPicker person={person} />}
        hint={`Message ${agent.named || !agent.main ? agent.name : "your agent"}`}
        draft={draft}
        onDraft={(text) => box.put(() => ({ draft: text }))}
        files={files}
        onAttach={(more) => box.put((now) => ({ files: [...now.files, ...more] }))}
        onRemove={(index) => box.put((now) => ({ files: now.files.filter((_, i) => i !== index) }))}
        onSend={() => {
          tell(agent, { text: draft.trim(), files });
          box.put(() => ({ draft: "", files: [] }));
        }}
        canStop={false}
        blocked={!agent.ready}
      />
    </MessageBox>
  );
}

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
  const isNarrow = (usePlan()?.box?.w ?? 680) < 460;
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

export const isEmail = (words: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(words.trim());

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
  const [email, setEmail] = useState("");
  const { invite, busy, failed, forget } = useInviting((invitation) => {
    setEmail("");
    props.onInvited(invitation);
  });
  const { to } = failed ?? {};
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
          placeholder={props.hint}
          autoComplete="off"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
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
