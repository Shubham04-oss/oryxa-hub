// The local agent's window: a conversation with the AI app on this Mac, in the workspace folder.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentText } from "../../../../web/src/markdown.tsx";
import { ToolRow } from "../../../../web/src/tool-row.tsx";
import { ApprovalCard, Empty, Icon, Mascot } from "../../../../web/src/ui.tsx";
import "../../../../web/src/tokens.css";
import type { Attached } from "../agent.ts";
import type { Check } from "../driver.ts";
import type { Bridge } from "../preload.ts";
import { type Message, rowOf, sent, shown } from "../thread.ts";
import { ChoiceCard } from "./choice-card.tsx";
import "./page.css";

const { localAgent } = window as unknown as { localAgent: Bridge };

function Local() {
  const [claude, setClaude] = useState<Check>();
  const [thread, setThread] = useState<readonly Message[]>([]);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  // Which reply was told to stop: ending a command can take a moment.
  const [stopping, setStopping] = useState<number>();
  const check = () => {
    setClaude(undefined);
    void localAgent.check().then(setClaude);
  };
  useEffect(check, []);
  useEffect(() => localAgent.onEvent((event) => setThread((was) => shown(was, event))), []);

  const last = thread.at(-1);
  const working = last !== undefined && last.end === undefined;
  // A used-up plan may be back, or topped up, before it said: only trying tells.
  const ready = claude?.status === "ready" || claude?.status === "limit";
  const tooBig = files.reduce((sum, { size }) => sum + size, 0) > 100_000_000;

  async function send() {
    const text = draft.trim();
    if ((!text && !files.length) || !ready || tooBig) return;
    setDraft("");
    setFiles([]);
    const names = files.map(({ name }) => name);
    const attached = await Promise.all(
      files.map(
        async (file): Promise<Attached> => ({
          name: file.name,
          data: new Uint8Array(await file.arrayBuffer()),
        }),
      ),
    );
    setThread((was) => sent(was, text, names));
    void localAgent.send(text, attached);
  }

  return (
    <div className="local">
      <header className="app-header">
        <h1 className="local-title">On this Mac</h1>
        <button
          type="button"
          className="button small"
          onClick={() => void localAgent.openFolder()}
          title="~/Oryxa/Workspace"
        >
          Open workspace
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={() => {
            void localAgent.reset();
            setThread([]);
            setStopping(undefined);
          }}
        >
          <Icon name="plus" />
          <span className="sr-only">New conversation</span>
        </button>
      </header>
      <section className="chat" aria-label="Conversation">
        {/* Reversed, so the newest line stays in view as a reply streams in. */}
        <div className="thread" aria-live="polite">
          <div className="thread-lines">
            {thread.length === 0 && (
              <div className="chat-empty">
                <Mascot size={120} className="mascot" />
                <Empty>Runs on your Claude Code, in ~/Oryxa/Workspace.</Empty>
              </div>
            )}
            {thread.map((message) => (
              <Line key={message.id} message={message} />
            ))}
          </div>
        </div>
        <div className="chat-foot">
          <Trouble claude={claude} check={check} />
          {files.length > 0 && (
            <p className="caption">
              {tooBig
                ? "That is over 100 MB. Put big files in the workspace folder instead. "
                : `Attached: ${files.map(({ name }) => name).join(", ")} `}
              <button type="button" className="button small" onClick={() => setFiles([])}>
                Remove
              </button>
            </p>
          )}
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <input
              id="files"
              className="sr-only file-input"
              type="file"
              multiple
              onChange={(e) => {
                setFiles([...files, ...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <label htmlFor="files" className="icon-button" title="Attach a file">
              <Icon name="attach" />
              <span className="sr-only">Attach a file</span>
            </label>
            <textarea
              rows={1}
              aria-label="Message"
              placeholder="What should it do on this Mac?"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void send();
              }}
            />
            {working && (
              <button
                type="button"
                className="icon-button stop"
                disabled={stopping === last.id}
                onClick={() => {
                  setStopping(last.id);
                  void localAgent.stop();
                }}
              >
                <Icon name="stop" />
                <span className="sr-only">Stop</span>
              </button>
            )}
            <button type="submit" className="send" disabled={!ready}>
              <Icon name="send" />
              <span className="sr-only">Send</span>
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}

/** Why it can't answer, and the way out. */
function Trouble({ claude, check }: { claude: Check | undefined; check: () => void }) {
  const [signingIn, setSigningIn] = useState(false);
  if (claude === undefined) return <p className="caption">Looking for Claude Code</p>;
  const { status, until } = claude;
  if (status === "ready") return null;
  if (status === "limit")
    return (
      <p className="notice">
        {ends.limit} {until && `It comes back ${when(until)}.`}
      </p>
    );
  const again = (
    <button type="button" className="button small" onClick={check}>
      Check again
    </button>
  );
  if (status === "signed_out")
    return (
      <p className="notice" role="alert">
        Claude Code is signed out.{" "}
        <button
          type="button"
          className="button small"
          disabled={signingIn}
          onClick={() => {
            setSigningIn(true);
            void localAgent.signIn().then(() => {
              setSigningIn(false);
              check();
            });
          }}
        >
          {signingIn ? "Finish in your browser" : "Sign in"}
        </button>
      </p>
    );
  return (
    <p className="notice" role="alert">
      {status === "too_old"
        ? "Claude Code is too old. Update it, then check again. "
        : "This needs Claude Code, which isn't on this Mac. "}
      {status === "not_installed" && (
        <a
          className="button small"
          href="https://claude.com/product/claude-code"
          target="_blank"
          rel="noreferrer"
        >
          Install Claude Code
        </a>
      )}{" "}
      {again}
    </p>
  );
}

const when = (time: string) =>
  new Date(time).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

const ends = {
  done: undefined,
  // The tool row says it, when there is one.
  stopped: "Stopped.",
  limit: "Your Claude plan is used up for now.",
  signed_out: "Claude Code is signed out. Sign in, then try again.",
  failed: "That did not work. Try again.",
};

function Line({ message }: { message: Message }) {
  const mine = message.from === "person";
  const row = rowOf(message);
  const end = message.end && (message.end === "stopped" && row ? undefined : ends[message.end]);
  return (
    <article className="message" data-role={mine ? "user" : "agent"}>
      <header className="message-head">
        {mine ? (
          <span className="sr-only">You</span>
        ) : (
          <>
            <Mascot size={22} />
            <span className="message-who">Your agent</span>
          </>
        )}
      </header>
      {row && (
        <div className="tools">
          <ToolRow row={row} />
        </div>
      )}
      {message.asks.length > 0 && (
        <div className="message-cards">
          {message.asks.map((ask) =>
            "choices" in ask ? (
              <ChoiceCard
                key={ask.id}
                id={ask.id}
                choices={ask.choices}
                onAnswer={(answer) => void localAgent.answer(ask.id, answer)}
              />
            ) : (
              <ApprovalCard
                key={ask.id}
                who="Your agent"
                what={ask.question.what}
                detail={<pre className="local-command">{ask.question.detail}</pre>}
                options={[
                  {
                    id: "yes",
                    label: ask.question.lasts === "once" ? "Allow once" : "Allow in this chat",
                  },
                  { id: "no", label: "Don't allow" },
                ]}
                onAnswer={(answer) =>
                  void localAgent.answer(ask.id, "optionId" in answer && answer.optionId === "yes")
                }
              />
            ),
          )}
        </div>
      )}
      <div className="message-body">
        {mine ? message.text && <p>{message.text}</p> : <AgentText text={message.text} />}
        {message.files?.map((name) => (
          <p key={name} className="file">
            File: {name}
          </p>
        ))}
        {!message.end && !message.text && !row && !message.asks.length && (
          <p className="loading" data-text="Working">
            Working
          </p>
        )}
        {end && (
          <p className="caption" role="status">
            {end}
            {message.end === "limit" && message.until && ` It comes back ${when(message.until)}.`}
          </p>
        )}
      </div>
    </article>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(
  <StrictMode>
    <Local />
  </StrictMode>,
);
