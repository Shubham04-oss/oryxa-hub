// Chat with the main agent: the open conversation, the box you type in, your conversations.
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ClientError, SessionFailedError, TurnFailedError } from "eve/client";
import { activeTurn, openInteractions } from "eve/events";
import { type EveMessage, useEveAgent } from "eve/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useSession } from "../auth.tsx";
import { AgentBrowser, lastBrowser } from "../browser-pane.tsx";
import { loadChat, newChatId, type SavedChat, saveChat, touchChat } from "../data/chats.ts";
import { AgentText } from "../markdown.tsx";
import { ToolRow, toolRow } from "../tool-row.tsx";
import {
  type Answer,
  type AnswerState,
  ApprovalCard,
  Empty,
  Icon,
  Loaded,
  Mascot,
  useLoad,
} from "../ui.tsx";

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

// The list of conversations lives in the frame's sidebar, beside every page.
export function ChatPage() {
  const { id } = useParams({ from: "/app/chat/$id" });
  return <OpenChat key={id} id={id} />;
}

/** Asks the hub which eve session the conversation is, if any, before opening it. */
function OpenChat({ id }: { id: string }) {
  const [load, retry] = useLoad(() => loadChat(id));
  return (
    <Loaded load={load} retry={retry}>
      {(saved) => <Conversation id={id} saved={saved} />}
    </Loaded>
  );
}

function Conversation(props: { id: string; saved: SavedChat }) {
  const { id, saved } = props;
  const session = useSession();
  const navigate = useNavigate();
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

  // eve's session, recorded on the hub so the conversation reopens anywhere. A record that fails
  // is tried again with the next message.
  const recorded = useRef(saved.session?.sessionId);
  const record = (sessionId: string) => {
    if (recorded.current === sessionId) return;
    saveChat(id, { session: { sessionId, streamIndex: 0 } }).then(
      () => {
        recorded.current = sessionId;
      },
      () => undefined,
    );
  };

  async function send(text: string, attached: FilePart[]) {
    setSendFailure(undefined);
    try {
      // The list entry exists before send(), so a reload right after still finds this conversation.
      await touchChat(id, text || attached[0]?.filename || "Attachment");
      const delivery = await authed(() =>
        agent.send(attached.length ? [{ type: "text", text }, ...attached] : text),
      );
      record(delivery.sessionId);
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

  const browser = lastBrowser(agent.messages);
  const asking = prompts.some((p) => p.call?.name === "browser_act");

  return (
    <>
      <ChatView
        messages={agent.messages}
        working={agent.status === "busy"}
        canStop={activeTurn(agent.view) !== undefined}
        liveTurn={activeTurn(agent.view)?.turnId}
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
      {browser && (
        <AgentBrowser
          key={browser.id}
          at={browser}
          using={agent.status === "busy"}
          asking={asking}
          // The agent stopped to wait for the page, so it needs a word to carry on. One that is
          // waiting for any yes carries on with that, and a message would take its question away.
          onGivenBack={() => {
            if (!prompts.length) void send("The page is yours again.", []).catch(() => {});
          }}
        />
      )}
    </>
  );
}

/** A card waiting in the conversation, out of view: one quiet line, its gold dot, and Show. */
export function WaitingLine(props: { what: string; onShow: () => void }) {
  return (
    <p className="waiting-line" role="status">
      <span className="dot" aria-hidden="true" />
      <span className="waiting-line-text">Waiting for your yes: {props.what}</span>
      <button type="button" className="waiting-show" onClick={props.onShow}>
        Show
      </button>
    </p>
  );
}

// An approval's prompt is its question, then on the next lines what a yes means.
const questionOf = ({ request }: Prompt) => request.title ?? request.prompt.split("\n")[0] ?? "";
const detailOf = ({ request }: Prompt) => request.prompt.split("\n").slice(1).join(" ");

function lastUserText(messages: readonly EveMessage[]): string | undefined {
  const message = messages.findLast((m) => m.role === "user");
  return message?.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
}

export function ChatView(props: {
  messages: readonly EveMessage[];
  working: boolean;
  canStop: boolean;
  /** The turn still running, if any: its replies stay live after the person writes again. */
  liveTurn?: string;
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
  const callsIn = (message: EveMessage) =>
    new Set(message.parts.flatMap((part) => (part.type === "tool" ? [part.callId] : [])));
  const placed = new Set(props.messages.flatMap((message) => [...callsIn(message)]));
  const card = (prompt: Prompt) => (
    <ApprovalCard
      key={prompt.interactionId}
      who="Your agent"
      what={questionOf(prompt)}
      why={prompt.request.title ? prompt.request.prompt : undefined}
      detail={
        <>
          {!prompt.request.title && detailOf(prompt) && (
            <p className="approval-why">{detailOf(prompt)}</p>
          )}
          {prompt.call && <p className="caption">Action: {prompt.call.name}</p>}
        </>
      }
      options={prompt.request.options ?? []}
      freeform={prompt.request.allowFreeform ?? !prompt.request.options?.length}
      state={props.answers[prompt.interactionId]}
      onAnswer={(answer) => props.onAnswer(prompt.interactionId, answer)}
    />
  );
  // A card in the conversation that scrolls out of view leaves one quiet line above the box.
  const thread = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState<string>();
  const inline = props.prompts.filter((p) => p.call && placed.has(p.call.callId));
  const inlineIds = inline.map((p) => p.interactionId).join(" ");
  useEffect(() => {
    const root = thread.current;
    setAway(undefined);
    if (!root || !inlineIds) return;
    const out = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.interaction ?? "";
          if (entry.isIntersecting) out.delete(id);
          else out.add(id);
        }
        setAway([...out][0]);
      },
      { root },
    );
    for (const card of root.querySelectorAll<HTMLElement>("[data-interaction]"))
      observer.observe(card);
    return () => observer.disconnect();
  }, [inlineIds]);
  const awayPrompt = inline.find((p) => p.interactionId === away);
  // A reply is live while its turn runs, though the person may have written since (eve steers).
  const isLive = (message: EveMessage) =>
    (props.working || props.resuming) &&
    (message.metadata?.turnId === undefined
      ? message === last
      : message.metadata.turnId === props.liveTurn);
  // The row's own words replace "Working" once a call is running or waits for the person.
  const quiet = props.messages.some((message) => {
    const glyph = isLive(message) && toolRow(message.parts, true)?.glyph;
    return glyph === "running" || glyph === "waiting";
  });
  // Removed from the organization: nothing here works any more, and retrying will not help.
  if (props.failure === "removed")
    return (
      <section className="page">
        <p className="notice" role="alert">
          Not available.
        </p>
        <button type="button" className="button" onClick={props.onSignOut}>
          Sign out
        </button>
      </section>
    );
  const blocked =
    props.resuming || props.failure === "stranded" || props.failure === "no-organization";
  return (
    <section className="chat" aria-labelledby="chat-heading">
      <h1 id="chat-heading" className="sr-only">
        Chat
      </h1>
      {/* Reversed, so the newest line stays in view as a reply streams in. */}
      <div className="thread" aria-live="polite" ref={thread}>
        <div className="thread-lines">
          {props.messages.length === 0 && (
            <div className="chat-empty">
              <Mascot size={160} className="mascot bob" />
              <Empty>No messages yet. Say what you need.</Empty>
            </div>
          )}
          {props.messages.map((message) => {
            const calls = callsIn(message);
            return (
              <Message
                key={message.id}
                message={message}
                live={isLive(message)}
                cards={inline
                  .filter((p) => p.call && calls.has(p.call.callId))
                  .map((p) => (
                    <div key={p.interactionId} data-interaction={p.interactionId}>
                      {card(p)}
                    </div>
                  ))}
              />
            );
          })}
          {props.working && !quiet && (
            <p className="loading" data-text="Working">
              Working
            </p>
          )}
        </div>
      </div>
      <div className="chat-foot">
        {/* A card about no call in the conversation waits here, above the box. */}
        {props.prompts.filter((p) => !p.call || !placed.has(p.call.callId)).map(card)}
        {props.failure === "failed" && (
          <p className="notice" role="alert">
            That did not work.{" "}
            <button type="button" className="button small" onClick={props.onRetry}>
              Try again
            </button>
          </p>
        )}
        {props.failure === "stranded" && (
          <p className="notice" role="alert">
            This conversation can't continue after an update. Start a new one; your agent still
            remembers what matters.{" "}
            <button type="button" className="button small" onClick={props.onNew}>
              New conversation
            </button>
          </p>
        )}
        {props.failure === "unreachable" && (
          <p className="notice" role="alert">
            Cannot reach your agent.{" "}
            <button type="button" className="button small" onClick={props.onSend}>
              Try again
            </button>
          </p>
        )}
        {props.failure === "no-organization" && (
          <p className="notice" role="alert">
            Your account is not part of an organization yet. Ask your admin to add you.
          </p>
        )}
        {props.failure === "expired" && (
          <p className="notice" role="alert">
            Your sign-in ended. Signing you in again.
          </p>
        )}
        {awayPrompt && (
          <WaitingLine
            what={questionOf(awayPrompt)}
            onShow={() =>
              thread.current
                ?.querySelector(`[data-interaction="${CSS.escape(awayPrompt.interactionId)}"]`)
                ?.scrollIntoView({ block: "nearest" })
            }
          />
        )}
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            props.onSend();
          }}
        >
          <input
            id={fileId}
            className="sr-only file-input"
            type="file"
            multiple
            onChange={(e) => void readFiles(e.target.files).then(props.onFiles)}
          />
          <label htmlFor={fileId} className="icon-button" title="Attach a file">
            <Icon name="attach" />
            <span className="sr-only">Attach a file</span>
          </label>
          <label htmlFor={boxId} className="sr-only">
            Message
          </label>
          <textarea
            id={boxId}
            rows={1}
            placeholder="Message your agent"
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
          {props.canStop && (
            <button type="button" className="icon-button stop" onClick={props.onStop}>
              <Icon name="stop" />
              <span className="sr-only">Stop</span>
            </button>
          )}
          <button type="submit" className="send" disabled={blocked}>
            <Icon name="send" />
            <span className="sr-only">Send</span>
          </button>
        </form>
        {props.files.length > 0 && (
          <p className="caption">Attached: {props.files.map((f) => f.filename).join(", ")}</p>
        )}
      </div>
    </section>
  );
}

function Message(props: { message: EveMessage; live: boolean; cards: ReactNode[] }) {
  const { message } = props;
  const row = toolRow(message.parts, props.live);
  const mine = message.role === "user";
  return (
    <article className="message" data-role={mine ? "user" : "agent"}>
      <header className="message-head">
        {mine ? (
          <span className="sr-only">You</span>
        ) : (
          <>
            <Mascot size={22} />
            <Link to="/agents/$id" params={{ id: "main" }} className="message-who">
              Your agent
            </Link>
          </>
        )}
        {message.metadata?.status === "failed" && <span className="error"> Not sent</span>}
      </header>
      {row && (
        <div className="tools">
          <ToolRow row={row} />
        </div>
      )}
      {props.cards.length > 0 && <div className="message-cards">{props.cards}</div>}
      <div className="message-body">
        {message.parts.map((part, index) => {
          if (part.type === "text")
            return mine ? (
              <p key={part.id ?? index}>{part.text}</p>
            ) : (
              <AgentText key={part.id ?? index} text={part.text} />
            );
          if (part.type === "file")
            return (
              <p key={part.filename ?? index} className="file">
                File: {part.filename ?? part.mediaType}
              </p>
            );
          return null;
        })}
      </div>
    </article>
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
