// The local agent's window: a conversation with the AI app on this Mac, in the workspace folder.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentText } from "../../../../web/src/markdown.tsx";
import { ToolRow } from "../../../../web/src/tool-row.tsx";
import { ApprovalCard, Empty, Icon, Mascot } from "../../../../web/src/ui.tsx";
import "../../../../web/src/tokens.css";
import type { Attached } from "../agent.ts";
import type { App, Check, End } from "../driver.ts";
import type { Bridge } from "../preload.ts";
import { type Message, rowOf, sent, shown } from "../thread.ts";
import { ChoiceCard } from "./choice-card.tsx";
import "./page.css";

const { localAgent } = window as unknown as { localAgent: Bridge };

const apps: Record<App, { name: string; program: string; get: string }> = {
  claude: {
    name: "Claude",
    program: "Claude Code",
    get: "https://claude.com/product/claude-code",
  },
  codex: { name: "Codex", program: "Codex", get: "https://developers.openai.com/codex/cli" },
};
const names = Object.keys(apps) as App[];
// A used-up plan may be back, or topped up, before it said: only trying tells.
const canAnswer = (check?: Check) => check?.status === "ready" || check?.status === "limit";

function Local() {
  const [checks, setChecks] = useState<Partial<Record<App, Check>>>({});
  const [picked, setPicked] = useState<App>();
  const [thread, setThread] = useState<readonly Message[]>([]);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  // Which reply was told to stop: ending a command can take a moment.
  const [stopping, setStopping] = useState<number>();
  const check = (app: App) => {
    setChecks((was) => ({ ...was, [app]: undefined }));
    void localAgent.check(app).then((now) => setChecks((was) => ({ ...was, [app]: now })));
  };
  // Both, so either is ready the moment it is picked.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the window opens
  useEffect(() => names.forEach(check), []);
  useEffect(() => localAgent.onEvent((event) => setThread((was) => shown(was, event))), []);

  const last = thread.at(-1);
  const working = last !== undefined && last.end === undefined;
  // Until the person picks: the first that can answer, and Claude while neither can.
  const app = picked ?? names.find((name) => canAnswer(checks[name])) ?? "claude";
  const ready = canAnswer(checks[app]);
  const tooBig = files.reduce((sum, { size }) => sum + size, 0) > 100_000_000;

  async function send() {
    const text = draft.trim();
    if ((!text && !files.length) || !ready || tooBig) return;
    setDraft("");
    setFiles([]);
    const attachedNames = files.map(({ name }) => name);
    const attached = await Promise.all(
      files.map(
        async (file): Promise<Attached> => ({
          name: file.name,
          data: new Uint8Array(await file.arrayBuffer()),
        }),
      ),
    );
    setThread((was) => sent(was, app, text, attachedNames));
    void localAgent.send(app, text, attached);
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
                <Empty>Runs on your {apps[app].program}, in ~/Oryxa/Workspace.</Empty>
              </div>
            )}
            {thread.map((message) => (
              <Line key={message.id} message={message} />
            ))}
          </div>
        </div>
        <div className="chat-foot">
          <Trouble key={app} app={app} state={checks[app]} check={() => check(app)} />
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
            <select
              className="button small"
              aria-label="Who answers"
              value={app}
              onChange={(e) => setPicked(e.target.value as App)}
            >
              {names.map((name) => (
                <option key={name} value={name}>
                  {apps[name].name}
                </option>
              ))}
            </select>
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
function Trouble(props: { app: App; state: Check | undefined; check: () => void }) {
  const { app, state, check } = props;
  const { program, get } = apps[app];
  const [signingIn, setSigningIn] = useState(false);
  if (state === undefined) return <p className="caption">Looking for {program}</p>;
  const { status, until } = state;
  if (status === "ready") return null;
  if (status === "limit")
    return (
      <p className="notice">
        {endOf("limit", app)} {until && `It comes back ${when(until)}.`}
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
        {program} is signed out.{" "}
        <button
          type="button"
          className="button small"
          disabled={signingIn}
          onClick={() => {
            setSigningIn(true);
            void localAgent.signIn(app).then(() => {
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
        ? `${program} is too old. Update it, then check again. `
        : `This needs ${program}, which isn't on this Mac. `}
      {status === "not_installed" && (
        <a className="button small" href={get} target="_blank" rel="noreferrer">
          Install {program}
        </a>
      )}{" "}
      {again}
    </p>
  );
}

const when = (time: string) =>
  new Date(time).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

const endOf = (end: End, app: App): string | undefined =>
  ({
    done: undefined,
    // The tool row says it, when there is one.
    stopped: "Stopped.",
    limit: `Your ${apps[app].name} plan is used up for now.`,
    signed_out: `${apps[app].program} is signed out. Sign in, then try again.`,
    failed: "That did not work. Try again.",
  })[end];

function Line({ message }: { message: Message }) {
  const mine = message.from === "person";
  const row = rowOf(message);
  const end = message.end === "stopped" && row ? undefined : message.end;
  const said = end && endOf(end, message.by);
  return (
    <article className="message" data-role={mine ? "user" : "agent"}>
      <header className="message-head">
        {mine ? (
          <span className="sr-only">You</span>
        ) : (
          <>
            <Mascot size={22} />
            <span className="message-who">Your agent, on {apps[message.by].name}</span>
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
        {said && (
          <p className="caption" role="status">
            {said}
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
