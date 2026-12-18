// Chat with the main agent: the open conversation, the box you type in, your conversations.
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ClientError, SessionFailedError, TurnFailedError } from "eve/client";
import { activeTurn, openInteractions } from "eve/events";
import { type EveMessage, type EveToolPart, useEveAgent } from "eve/react";
import { useEffect, useId, useRef, useState } from "react";
import { useSession } from "../auth.tsx";
import {
  type ChatSummary,
  isKnownChat,
  listChats,
  loadChat,
  newChatId,
  saveChat,
  touchChat,
} from "../data/chats.ts";
import { AgentText } from "../markdown.tsx";
import { type Answer, type AnswerState, ApprovalCard, Empty, StandIn } from "../ui.tsx";

export type Failure =
  "failed" | "stranded" | "unreachable" | "expired" | "signed-out" | "no-organization" | "removed";

/**
 * What went wrong, from the hub's answer. eve's ClientError carries the HTTP status and the body's
 * top-level `code`; no response at all, or the hub unable to check sign-in (503), is "unreachable".
 */
export function classify(error: unknown): Failure {
  if (ClientError.is(error)) {
    const { status, code } = error;
    if (status === 401 && code === "invalid_token") return "expired";
    // No session cookie at all: eve's own refusal.
    if (status === 401 && code === "unauthorized") return "signed-out";
    // A same-origin browser always sends Origin, so this means something in between broke it.
    if (status === 403 && code === "cross_site_request") return "unreachable";
    if (status === 403 && code === "organization_required") return "no-organization";
    if (status === 403 && code === "person_removed") return "removed";
    if (status === 503 && code === "auth_unavailable") return "unreachable";
    if (code === "session_stranded") return "stranded";
    return "failed";
  }
  if (TurnFailedError.is(error) || SessionFailedError.is(error)) return "failed";
  return "unreachable";
}

/**
 * Runs a hub call; when the session is refused as invalid, renews it once and tries again. A refused
 * renewal, or a second refusal, sends the person to sign in again. Nothing else is retried.
 */
export async function retryOnExpired<T>(
  run: () => Promise<T>,
  refresh: () => Promise<boolean>,
  signInAgain: () => void,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (classify(error) === "signed-out") signInAgain();
    if (classify(error) !== "expired") throw error;
    if (!(await refresh())) {
      signInAgain();
      throw error;
    }
  }
  try {
    return await run();
  } catch (error) {
    const again = classify(error);
    if (again === "expired" || again === "signed-out") signInAgain();
    throw error;
  }
}

type Prompt = ReturnType<typeof openInteractions>[number];
type FilePart = { type: "file"; data: string; mediaType: string; filename: string };

export function ChatPage() {
  const { id } = useParams({ from: "/app/chat/$id" });
  // The frame renders pages only for a signed-in person.
  const person = useSession().person?.id ?? "";
  const [chats, setChats] = useState(() => listChats(person));
  return (
    <>
      <Conversation
        key={id}
        id={id}
        person={person}
        onActivity={() => setChats(listChats(person))}
      />
      <ConversationList chats={chats} currentId={id} />
    </>
  );
}

function Conversation(props: { id: string; person: string; onActivity: () => void }) {
  const { id, person, onActivity } = props;
  const session = useSession();
  const navigate = useNavigate();
  const [saved] = useState(() => loadChat(person, id));
  const agent = useEveAgent({
    initialEvents: saved.events ?? [],
    initialSession: saved.session,
    // A reload mid-reply reconnects and carries on.
    resume: saved.session !== undefined,
  });
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<FilePart[]>([]);
  const [sendFailure, setSendFailure] = useState<Failure>();
  const [answers, setAnswers] = useState<Record<string, AnswerState>>({});

  useEffect(() => {
    if (agent.session && isKnownChat(person, id))
      saveChat(person, id, { session: agent.session, events: agent.events });
  }, [person, id, agent.session, agent.events]);

  async function send(text: string, attached: FilePart[]) {
    setSendFailure(undefined);
    // The list entry exists before send(), so a reload right after still finds this conversation.
    touchChat(person, id, text || attached[0]?.filename || "Attachment");
    onActivity();
    try {
      await authed(() =>
        agent.send(attached.length ? [{ type: "text", text }, ...attached] : text),
      );
    } catch (error) {
      setSendFailure(classify(error));
      throw error;
    }
  }

  function authed<T>(run: () => Promise<T>): Promise<T> {
    return retryOnExpired(run, session.refresh, session.expire);
  }

  // A stream or catch-up refused for an expired token: refresh once and catch up again; refused
  // a second time, sign in again.
  const streamFailure = agent.error ? classify(agent.error) : undefined;
  const seen = useRef<unknown>(undefined);
  const refusals = useRef(0);
  useEffect(() => {
    if (streamFailure === "signed-out") return session.expire();
    if (streamFailure !== "expired" || seen.current === agent.error) return;
    seen.current = agent.error;
    refusals.current += 1;
    if (refusals.current > 1) {
      session.expire();
      return;
    }
    void session
      .refresh()
      .then((renewed) => (renewed ? agent.resume() : session.expire()))
      .catch(() => {});
  });

  const prompts = openInteractions(agent.view).filter(
    (p) => p.request.kind !== "sign-in" && p.answer === undefined,
  );

  return (
    <ChatView
      messages={agent.messages}
      working={agent.status === "busy"}
      canStop={activeTurn(agent.view) !== undefined}
      resuming={agent.status === "resuming"}
      prompts={prompts}
      answers={answers}
      failure={sendFailure ?? streamFailure}
      draft={draft}
      onDraft={setDraft}
      files={files}
      onFiles={setFiles}
      onSend={() => {
        const text = draft.trim();
        const attached = files;
        if (!text && !attached.length) return;
        setDraft("");
        setFiles([]);
        // What you typed is kept when it did not go through.
        send(text, attached).catch(() => {
          setDraft(text);
          setFiles(attached);
        });
      }}
      onRetry={() => {
        const last = lastUserText(agent.messages);
        if (last) void send(last, []).catch(() => {});
      }}
      onStop={() => void agent.cancel().catch(() => {})}
      onSignOut={session.signOut}
      onNew={() => void navigate({ to: "/chat/$id", params: { id: newChatId() } })}
      onAnswer={(interactionId, answer) => {
        setAnswers((a) => ({ ...a, [interactionId]: "sending" }));
        authed(() => agent.respond([{ interactionId, ...answer }])).then(
          () => setAnswers((a) => ({ ...a, [interactionId]: "idle" })),
          () => setAnswers((a) => ({ ...a, [interactionId]: "failed" })),
        );
      }}
    />
  );
}

function lastUserText(messages: readonly EveMessage[]): string | undefined {
  const message = messages.findLast((m) => m.role === "user");
  return message?.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
}

export function ChatView(props: {
  messages: readonly EveMessage[];
  working: boolean;
  canStop: boolean;
  resuming: boolean;
  prompts: readonly Prompt[];
  answers: Record<string, AnswerState>;
  failure?: Failure;
  draft: string;
  onDraft: (text: string) => void;
  files: readonly FilePart[];
  onFiles: (files: FilePart[]) => void;
  onSend: () => void;
  onRetry: () => void;
  onStop: () => void;
  onSignOut: () => void;
  onNew: () => void;
  onAnswer: (interactionId: string, answer: Answer) => void;
}) {
  const boxId = useId();
  const fileId = useId();
  const last = props.messages.at(-1);
  // Removed from the organization: nothing here works any more, and retrying will not help.
  if (props.failure === "removed")
    return (
      <section>
        <p role="alert">Not available.</p>
        <button type="button" onClick={props.onSignOut}>
          Sign out
        </button>
      </section>
    );
  const blocked =
    props.resuming || props.failure === "stranded" || props.failure === "no-organization";
  return (
    <section aria-labelledby="chat-heading">
      <h1 id="chat-heading">Chat</h1>
      <div aria-live="polite">
        {props.messages.length === 0 && <Empty>No messages yet. Say what you need.</Empty>}
        {props.messages.map((message) => (
          <Message key={message.id} message={message} live={props.working && message === last} />
        ))}
      </div>
      {props.prompts.map((prompt) => (
        <ApprovalCard
          key={prompt.interactionId}
          who="Your agent"
          what={prompt.request.title ?? prompt.request.prompt}
          why={prompt.request.title ? prompt.request.prompt : undefined}
          detail={prompt.call && <p className="muted">Action: {prompt.call.name}</p>}
          options={prompt.request.options ?? []}
          freeform={prompt.request.allowFreeform ?? !prompt.request.options?.length}
          state={props.answers[prompt.interactionId]}
          onAnswer={(answer) => props.onAnswer(prompt.interactionId, answer)}
        />
      ))}
      {props.failure === "failed" && (
        <p role="alert">
          That did not work.{" "}
          <button type="button" onClick={props.onRetry}>
            Try again
          </button>
        </p>
      )}
      {props.failure === "stranded" && (
        <p role="alert">
          This conversation can't continue after an update. Start a new one; your agent still
          remembers what matters.{" "}
          <button type="button" onClick={props.onNew}>
            New conversation
          </button>
        </p>
      )}
      {props.failure === "unreachable" && (
        <p role="alert">
          Cannot reach your agent.{" "}
          <button type="button" onClick={props.onSend}>
            Try again
          </button>
        </p>
      )}
      {props.failure === "no-organization" && (
        <p role="alert">
          Your account is not part of an organization yet. Ask your admin to add you.
        </p>
      )}
      {props.failure === "expired" && <p role="alert">Your sign-in ended. Signing you in again.</p>}
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSend();
        }}
      >
        <label htmlFor={boxId} className="muted">
          Message
        </label>
        <textarea
          id={boxId}
          rows={2}
          value={props.draft}
          disabled={blocked}
          onChange={(e) => props.onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              props.onSend();
            }
          }}
        />
        <label htmlFor={fileId} className="muted">
          Attach
        </label>
        <input
          id={fileId}
          type="file"
          multiple
          onChange={(e) => void readFiles(e.target.files).then(props.onFiles)}
        />
        <button type="submit" disabled={blocked}>
          Send
        </button>
        {props.canStop && (
          <button type="button" onClick={props.onStop}>
            Stop
          </button>
        )}
      </form>
      {props.files.length > 0 && (
        <p className="muted">Attached: {props.files.map((f) => f.filename).join(", ")}</p>
      )}
    </section>
  );
}

function Message({ message, live }: { message: EveMessage; live: boolean }) {
  const steps = message.parts.filter(
    (p): p is EveToolPart => p.type === "tool" && !p.hidden && p.kind !== "control",
  );
  const stepList = (
    <ol>
      {steps.map((step) => (
        <li key={step.callId}>{step.label}</li>
      ))}
    </ol>
  );
  return (
    <article className="message">
      <header>
        <strong>
          {message.role === "user" ? (
            "You"
          ) : (
            <Link to="/agents/$id" params={{ id: "main" }}>
              Your agent
            </Link>
          )}
        </strong>
        {message.metadata?.status === "failed" && <span className="error"> Not sent</span>}
      </header>
      {steps.length > 0 &&
        (live ? (
          stepList
        ) : (
          <details>
            <summary>{steps.length === 1 ? "1 step" : `${steps.length} steps`}</summary>
            {stepList}
          </details>
        ))}
      {message.parts.map((part, index) => {
        if (part.type === "text")
          return message.role === "assistant" ? (
            <AgentText key={part.id ?? index} text={part.text} />
          ) : (
            <p key={part.id ?? index}>{part.text}</p>
          );
        if (part.type === "file")
          return (
            <p key={part.filename ?? index} className="muted">
              File: {part.filename ?? part.mediaType}
            </p>
          );
        return null;
      })}
    </article>
  );
}

function ConversationList({ chats, currentId }: { chats: ChatSummary[]; currentId: string }) {
  return (
    <nav aria-labelledby="conversations-heading">
      <h2 id="conversations-heading">
        Your conversations <StandIn />
      </h2>
      <p>
        <Link to="/chat/$id" params={{ id: newChatId() }}>
          New conversation
        </Link>
      </p>
      {chats.length === 0 ? (
        <Empty>No conversations yet.</Empty>
      ) : (
        <ul className="plain">
          {chats.map((chat) => (
            <li key={chat.id}>
              <Link
                to="/chat/$id"
                params={{ id: chat.id }}
                aria-current={chat.id === currentId ? "page" : undefined}
              >
                {chat.title}
              </Link>{" "}
              <span className="muted">{new Date(chat.lastActive).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}

function readFiles(list: FileList | null): Promise<FilePart[]> {
  return Promise.all(
    [...(list ?? [])].map(
      (file) =>
        new Promise<FilePart>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            resolve({
              type: "file",
              data: String(reader.result),
              mediaType: file.type || "application/octet-stream",
              filename: file.name,
            });
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        }),
    ),
  );
}
