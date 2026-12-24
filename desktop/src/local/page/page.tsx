// The local agent's window: a conversation with the AI app on this Mac, in the workspace folder.
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentText } from "../../../../web/src/markdown.tsx";
import { ToolRow } from "../../../../web/src/tool-row.tsx";
import { AskCard, Button, Icon, IconButton, Mascot, Notice } from "../../../../web/src/ui.tsx";
import "@fontsource-variable/inter/index.css";
import "../../../../web/src/styles/tokens.css";
import "../../../../web/src/styles/ui.css";
import "../../../../web/src/styles/frame.css";
import "../../../../web/src/styles/chat.css";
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
  const picker = useRef<HTMLInputElement>(null);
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

  const blank = thread.length === 0;
  const canSend = ready && !tooBig && (draft.trim() !== "" || files.length > 0);

  return (
    <div className="app local">
      <header className="app-header">
        <h1 className="app-title trunc">On this Mac</h1>
        <Button
          className="new-chat"
          onClick={() => void localAgent.openFolder()}
          title="~/Oryxa/Workspace"
        >
          Open workspace
        </Button>
        <IconButton
          label="New conversation"
          icon="plus"
          onClick={() => {
            void localAgent.reset();
            setThread([]);
            setStopping(undefined);
          }}
        />
      </header>
      <main className="app-main">
        <section className="chat" data-new={blank || undefined} aria-label="Conversation">
          {blank ? (
            <>
              <Mascot size={112} className="mascot bob" />
              <p>Runs on your {apps[app].program}, in ~/Oryxa/Workspace.</p>
            </>
          ) : (
            // Reversed, so the newest line stays in view as a reply streams in.
            <div className="thread" role="log">
              <div className="thread-lines">
                {thread.map((message) => (
                  <Line key={message.id} message={message} />
                ))}
              </div>
            </div>
          )}
          <div className="chat-foot">
            <Trouble key={app} app={app} state={checks[app]} check={() => check(app)} />
            {tooBig && (
              <Notice role="alert">
                That is over 100 MB. Put big files in the workspace folder instead.
              </Notice>
            )}
            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              {files.length > 0 && (
                <ul className="composer-files" aria-label="Attached">
                  {files.map((file, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be attached twice.
                    <li key={`${index} ${file.name}`}>
                      <Icon name="page" size={12} />
                      <span className="trunc">{file.name}</span>
                      <button
                        type="button"
                        className="composer-button"
                        aria-label={`Remove ${file.name}`}
                        onClick={() => setFiles(files.filter((_, at) => at !== index))}
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="composer-line">
                <input
                  ref={picker}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    setFiles([...files, ...(e.target.files ?? [])]);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  className="composer-button"
                  aria-label="Attach a file"
                  title="Attach a file"
                  onClick={() => picker.current?.click()}
                >
                  <Icon name="plus" size={15} />
                </button>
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
                <div className="composer-acts">
                  {working && (
                    <button
                      type="button"
                      className="composer-button stop"
                      aria-label="Stop"
                      title="Stop"
                      disabled={stopping === last.id}
                      onClick={() => {
                        setStopping(last.id);
                        void localAgent.stop();
                      }}
                    >
                      <span aria-hidden="true" />
                    </button>
                  )}
                  {(canSend || !working) && (
                    <button
                      type="submit"
                      className="composer-button send"
                      aria-label="Send"
                      title="Send"
                      aria-disabled={!canSend}
                    >
                      <Icon name="send" size={15} />
                    </button>
                  )}
                </div>
              </div>
            </form>
          </div>
        </section>
      </main>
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
      <Notice>
        {endOf("limit", app)} {until && `It comes back ${when(until)}.`}
      </Notice>
    );
  if (status === "signed_out")
    return signingIn ? (
      <Notice>Finish signing in, in your browser.</Notice>
    ) : (
      <Notice
        role="alert"
        loud={{
          label: "Sign in",
          onPick: () => {
            setSigningIn(true);
            void localAgent.signIn(app).then(() => {
              setSigningIn(false);
              check();
            });
          },
        }}
      >
        {program} is signed out.
      </Notice>
    );
  if (status === "too_old")
    return (
      <Notice role="alert" loud={{ label: "Check again", onPick: check }}>
        {program} is too old. Update it, then check again.
      </Notice>
    );
  return (
    <Notice
      role="alert"
      quiet={{
        label: `Install ${program}`,
        onPick: () => window.open(get, "_blank", "noreferrer"),
      }}
      loud={{ label: "Check again", onPick: check }}
    >
      This needs {program}, which isn't on this Mac.
    </Notice>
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
    off: "Your agent is off.",
  })[end];

function Line({ message }: { message: Message }) {
  const mine = message.from === "person";
  const row = rowOf(message);
  const end = message.end === "stopped" && row ? undefined : message.end;
  const said = end && endOf(end, message.by);
  if (mine)
    return (
      <article className="message" data-role="user">
        <span className="sr-only">You</span>
        {message.text && <p className="message-mine">{message.text}</p>}
        {message.files && message.files.length > 0 && (
          <ul className="message-files" aria-label="Attached">
            {message.files.map((name, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two files can have one name.
              <li key={`${index} ${name}`}>
                <Icon name="page" size={12} />
                <span className="trunc">{name}</span>
              </li>
            ))}
          </ul>
        )}
      </article>
    );
  return (
    <article className="message" data-role="agent">
      <span className="sr-only">Your agent, on {apps[message.by].name}</span>
      {row && <ToolRow row={row} />}
      <div className="message-body">
        {message.text && <AgentText text={message.text} />}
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
              <AskCard
                key={ask.id}
                icon={ask.question.lasts === "once" ? "terminal" : "globe"}
                title={ask.question.what}
                code={ask.question.detail}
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
