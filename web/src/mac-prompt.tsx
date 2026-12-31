// Live-parked interactive prompts from the person's Mac (Claude Code / Codex): multi-question
// choices with headers/previews, plan approval, MCP form & URL elicitation, and CLI dialogs.
import { useId, useState } from "react";
import { type OnBox, Questions, type Said } from "./choice.tsx";
import {
  encodeMacPromptAnswer,
  MAC_PROMPT_WIRE_TAG,
  type MacPrompt,
  type MacPromptWireAnswer,
} from "./data/mac-prompt.ts";
import { AgentText } from "./markdown.tsx";
import { type Answer, type AnswerState, AskScroll, Button, Closed, Icon, Switch } from "./ui.tsx";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const optionName = (label: string, at: number) => oneLine(label) || `Choice ${at + 1}`;

type PromptStateProps = {
  onBox?: OnBox;
  waits?: boolean;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
};

/** Renders any live-parked `MacPrompt` on the chat composer box or in Inbox / Your day. */
export function MacPromptCard({ prompt, ...rest }: { prompt: MacPrompt } & PromptStateProps) {
  const send = (wire: MacPromptWireAnswer) => rest.onAnswer({ text: encodeMacPromptAnswer(wire) });
  switch (prompt.kind) {
    case "question":
      return <QuestionPrompt prompt={prompt} send={send} {...rest} />;
    case "plan":
      return <PlanPrompt prompt={prompt} send={send} {...rest} />;
    case "elicitation":
      return prompt.mode === "url" ? (
        <UrlElicitationPrompt prompt={prompt} send={send} {...rest} />
      ) : (
        <FormElicitationPrompt prompt={prompt} send={send} {...rest} />
      );
    case "dialog":
      return <DialogPrompt prompt={prompt} send={send} {...rest} />;
  }
}

function PromptFooter(props: { state: AnswerState }) {
  return (
    <>
      {props.state === "sending" && (
        <p className="caption" role="status">
          Sending your answer
        </p>
      )}
      {props.state === "failed" && (
        <p className="error" role="alert">
          Could not send your answer. Try again.
        </p>
      )}
    </>
  );
}

function QuestionPrompt(
  props: {
    prompt: Extract<MacPrompt, { kind: "question" }>;
    send: (wire: MacPromptWireAnswer) => void;
  } & PromptStateProps,
) {
  const { prompt, send } = props;
  const encode = (said?: readonly Said[]) => {
    if (!said) {
      return send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "question", skipped: true });
    }
    const answers: Record<string, string> = {};
    for (const [n, q] of prompt.questions.entries()) {
      const { picked, own } = said[n] ?? { picked: [], own: "" };
      const names = picked.map((at) => optionName(q.options[at]?.label ?? "", at));
      const ownText = own.trim();
      const value = [...names, ownText].filter(Boolean).join(", ");
      if (value) answers[q.question] = value;
    }
    // Previews are reconstructed server-side from the stored prompt so answers stay compact for Inbox.
    const hasSecret = prompt.questions.some((q) => q.secret === true);
    send({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      ...(hasSecret && { hasSecret: true }),
      answers,
    });
  };
  return (
    <Questions
      asks={prompt.questions}
      previewFormat={prompt.previewFormat}
      waits={props.waits}
      onBox={props.onBox}
      state={props.state}
      onAnswer={encode}
    />
  );
}

function PlanPrompt(
  props: {
    prompt: Extract<MacPrompt, { kind: "plan" }>;
    send: (wire: MacPromptWireAnswer) => void;
  } & PromptStateProps,
) {
  const { prompt, send } = props;
  const [feedback, setFeedback] = useState("");
  const titleId = useId();
  const state = props.state ?? "idle";
  const busy = state === "sending";
  const held = busy || Boolean(props.waits);
  const planText = prompt.plan?.trim();
  const allowed = prompt.allowedPrompts ?? [];
  const hasDetail = Boolean(planText || allowed.length);
  const detail = (
    <>
      {planText && (
        <div className="message-body mac-plan-body">
          <AgentText text={planText} />
        </div>
      )}
      {allowed.length > 0 && (
        <div className="mac-plan-cmds">
          <p className="caption">Requested permissions</p>
          <ul>
            {allowed.map((item, idx) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two prompts can share a tool and wording.
              <li key={idx}>
                <strong>{item.tool}</strong>: {item.prompt}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
  const reject = () => {
    const trimmed = feedback.trim();
    send({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "plan",
      decision: "reject",
      ...(trimmed && { feedback: trimmed }),
    });
  };
  return (
    <section className="ask mac-plan" aria-labelledby={titleId} aria-busy={busy}>
      <div className="ask-head">
        <span className="ask-icon">
          <Icon name="page" size={15} />
        </span>
        <div className="ask-words">
          <h2 id={titleId}>Approve this plan?</h2>
        </div>
      </div>
      {hasDetail && (props.onBox ? <AskScroll>{detail}</AskScroll> : detail)}
      {state === "sent" || state === "already" ? (
        <Closed state={state} />
      ) : (
        <>
          <div className="ask-buttons">
            <Button
              kind="do"
              waiting={held}
              onClick={() =>
                send({
                  [MAC_PROMPT_WIRE_TAG]: 1,
                  kind: "plan",
                  decision: "approve",
                  mode: "acceptEdits",
                })
              }
            >
              Approve and apply edits
            </Button>
            <Button
              waiting={held}
              onClick={() =>
                send({
                  [MAC_PROMPT_WIRE_TAG]: 1,
                  kind: "plan",
                  decision: "approve",
                  mode: "default",
                })
              }
            >
              Approve (ask before edits)
            </Button>
            <Button waiting={held} onClick={reject}>
              Request changes
            </Button>
          </div>
          <form
            className="ask-answer"
            onSubmit={(event) => {
              event.preventDefault();
              if (!held) reject();
            }}
          >
            <input
              className="field"
              aria-label="Feedback for changes"
              placeholder="Optional feedback for changes"
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
            />
          </form>
          <PromptFooter state={state} />
        </>
      )}
    </section>
  );
}

type SchemaProp = {
  type?: string | readonly string[];
  title?: string;
  description?: string;
  enum?: readonly unknown[];
  enumNames?: readonly string[];
  oneOf?: readonly { const?: unknown; title?: string }[];
  format?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function primaryType(prop: SchemaProp): string {
  if (typeof prop.type === "string") return prop.type;
  if (Array.isArray(prop.type)) {
    const nonNull = prop.type.find((t) => t !== "null");
    if (typeof nonNull === "string") return nonNull;
  }
  return "string";
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

function enumOptionsOf(
  prop: SchemaProp,
): { key: string; label: string; value: string | number | boolean }[] | null {
  const isPrimitive = (v: unknown): v is string | number | boolean =>
    typeof v === "string" ||
    (typeof v === "number" && Number.isFinite(v)) ||
    typeof v === "boolean";
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    const names = Array.isArray(prop.enumNames) ? prop.enumNames : undefined;
    const entries = prop.enum.flatMap((value, idx) =>
      isPrimitive(value)
        ? [
            {
              key: String(idx),
              label: typeof names?.[idx] === "string" ? names[idx] : String(value),
              value,
            },
          ]
        : [],
    );
    if (entries.length > 0) return entries;
  }
  if (Array.isArray(prop.oneOf) && prop.oneOf.length > 0) {
    const entries = prop.oneOf.flatMap((entry, idx) => {
      if (!isRecord(entry) || !Object.hasOwn(entry, "const") || !isPrimitive(entry.const))
        return [];
      return [
        {
          key: String(idx),
          label: typeof entry.title === "string" ? entry.title : String(entry.const),
          value: entry.const,
        },
      ];
    });
    if (entries.length > 0) return entries;
  }
  return null;
}

function parseFormSchema(
  requestedSchema: Record<string, unknown> | undefined,
  propertyOrder: readonly string[] | undefined,
) {
  const rawProps = isRecord(requestedSchema?.properties) ? requestedSchema.properties : {};
  const properties = new Map<string, SchemaProp>();
  for (const [key, val] of Object.entries(rawProps)) {
    if (!FORBIDDEN_KEYS.has(key) && isRecord(val)) properties.set(key, val as SchemaProp);
  }
  const required = new Set<string>(
    Array.isArray(requestedSchema?.required)
      ? requestedSchema.required.filter(
          (k): k is string => typeof k === "string" && !FORBIDDEN_KEYS.has(k),
        )
      : [],
  );
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const key of propertyOrder ?? []) {
    if (properties.has(key) && !seen.has(key)) {
      ordered.push(key);
      seen.add(key);
    }
  }
  for (const key of properties.keys()) {
    if (!seen.has(key)) ordered.push(key);
  }
  return { properties, required, ordered };
}

function initialFormValues(ordered: readonly string[], properties: Map<string, SchemaProp>) {
  const values: Record<string, string | boolean> = Object.create(null);
  for (const key of ordered) {
    const prop = properties.get(key);
    if (!prop) continue;
    const kind = primaryType(prop);
    const options = enumOptionsOf(prop);
    if (kind === "boolean" && !options) {
      values[key] = typeof prop.default === "boolean" ? prop.default : false;
    } else if (options) {
      const idx =
        prop.default !== undefined ? options.findIndex((opt) => opt.value === prop.default) : -1;
      values[key] = idx >= 0 ? options[idx].key : "";
    } else if (kind === "array" && Array.isArray(prop.default)) {
      values[key] = prop.default.filter((v): v is string => typeof v === "string").join(", ");
    } else if (
      typeof prop.default === "string" ||
      typeof prop.default === "number" ||
      typeof prop.default === "boolean"
    ) {
      values[key] = String(prop.default);
    } else {
      values[key] = "";
    }
  }
  return values;
}

function FormElicitationPrompt(
  props: {
    prompt: Extract<MacPrompt, { kind: "elicitation" }>;
    send: (wire: MacPromptWireAnswer) => void;
  } & PromptStateProps,
) {
  const { prompt, send } = props;
  const titleId = useId();
  const fieldPrefix = useId();
  const { properties, required, ordered } = parseFormSchema(
    prompt.requestedSchema,
    prompt.propertyOrder,
  );
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    initialFormValues(ordered, properties),
  );
  const state = props.state ?? "idle";
  const busy = state === "sending";
  const held = busy || Boolean(props.waits);
  const title = prompt.title || prompt.displayName || `${prompt.serverName} needs your input`;
  const intro = [prompt.description, prompt.message].filter(Boolean).join("\n\n");

  const valid = ordered.every((key) => {
    const prop = properties.get(key);
    if (!prop) return true;
    const kind = primaryType(prop);
    const options = enumOptionsOf(prop);
    const val = values[key];
    const isReq = required.has(key);
    if (kind === "boolean" && !options) return typeof val === "boolean";
    const text = typeof val === "string" ? val.trim() : "";
    if (!text) return !isReq;
    if (!options && (kind === "number" || kind === "integer")) {
      const num = Number(text);
      if (!Number.isFinite(num)) return false;
      if (kind === "integer" && !Number.isInteger(num)) return false;
    }
    return true;
  });

  const buildContent = (): Record<string, string | number | boolean | string[]> => {
    const entries: [string, string | number | boolean | string[]][] = [];
    for (const key of ordered) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const prop = properties.get(key);
      if (!prop) continue;
      const kind = primaryType(prop);
      const options = enumOptionsOf(prop);
      const val = values[key];
      if (kind === "boolean" && !options) {
        entries.push([key, Boolean(val)]);
        continue;
      }
      const text = typeof val === "string" ? val : "";
      if (options) {
        const picked = options.find((opt) => opt.key === text);
        if (picked) entries.push([key, picked.value]);
        continue;
      }
      if (kind === "array") {
        const items = text
          .split(/[,\n]/)
          .map((item) => item.trim())
          .filter(Boolean);
        if (items.length > 0 || required.has(key)) entries.push([key, items]);
        continue;
      }
      if (kind === "number" || kind === "integer") {
        if (text.trim() !== "") entries.push([key, Number(text)]);
        continue;
      }
      if (text !== "" || required.has(key)) entries.push([key, text]);
    }
    return Object.fromEntries(entries);
  };

  const fields = (
    <div className="mac-form">
      {intro && <p className="caption">{intro}</p>}
      {ordered.map((key) => {
        const prop = properties.get(key);
        if (!prop) return null;
        const kind = primaryType(prop);
        const options = enumOptionsOf(prop);
        const label = asString(prop.title) || key;
        const description = asString(prop.description);
        const isReq = required.has(key);
        const id = `${fieldPrefix}-${key}`;
        const val = values[key];
        if (kind === "boolean" && !options) {
          return (
            <div key={key} className="mac-form-row mac-form-row-bool">
              <div className="mac-form-meta">
                <span className="mac-form-label">
                  {label}
                  {isReq && (
                    <span className="mac-form-req" aria-hidden="true">
                      *
                    </span>
                  )}
                </span>
                {description && <span className="caption">{description}</span>}
              </div>
              <Switch
                label={label}
                on={Boolean(val)}
                onChange={(on) => setValues((now) => ({ ...now, [key]: on }))}
              />
            </div>
          );
        }
        if (options) {
          return (
            <div key={key} className="mac-form-row">
              <label className="mac-form-label" htmlFor={id}>
                {label}
                {isReq && (
                  <span className="mac-form-req" aria-hidden="true">
                    *
                  </span>
                )}
              </label>
              {description && <span className="caption">{description}</span>}
              <select
                id={id}
                className="field mac-select"
                required={isReq}
                value={typeof val === "string" ? val : ""}
                onChange={(event) => setValues((now) => ({ ...now, [key]: event.target.value }))}
              >
                <option value="">Select…</option>
                {options.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          );
        }
        const fmt = asString(prop.format);
        const inputType =
          kind === "number" || kind === "integer"
            ? "number"
            : fmt === "email"
              ? "email"
              : fmt === "uri"
                ? "url"
                : fmt === "date"
                  ? "date"
                  : "text";
        return (
          <div key={key} className="mac-form-row">
            <label className="mac-form-label" htmlFor={id}>
              {label}
              {isReq && (
                <span className="mac-form-req" aria-hidden="true">
                  *
                </span>
              )}
            </label>
            {description && <span className="caption">{description}</span>}
            <input
              id={id}
              className="field"
              type={inputType}
              placeholder={kind === "array" ? "Comma-separated values" : undefined}
              step={kind === "integer" ? "1" : kind === "number" ? "any" : undefined}
              min={asNumber(prop.minimum)}
              max={asNumber(prop.maximum)}
              minLength={asNumber(prop.minLength)}
              maxLength={asNumber(prop.maxLength)}
              required={isReq}
              value={typeof val === "string" ? val : ""}
              onChange={(event) => setValues((now) => ({ ...now, [key]: event.target.value }))}
            />
          </div>
        );
      })}
    </div>
  );

  return (
    <form
      className="ask mac-elicitation"
      aria-labelledby={titleId}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (!held && valid) {
          send({
            [MAC_PROMPT_WIRE_TAG]: 1,
            kind: "elicitation",
            action: "accept",
            content: buildContent(),
          });
        }
      }}
    >
      <div className="ask-head">
        <span className="ask-icon">
          <Icon name="apps" size={15} />
        </span>
        <div className="ask-words">
          <span className="pick-header">{prompt.serverName}</span>
          <h2 id={titleId}>{title}</h2>
        </div>
      </div>
      {props.onBox ? <AskScroll>{fields}</AskScroll> : fields}
      {state === "sent" || state === "already" ? (
        <Closed state={state} />
      ) : (
        <>
          <div className="ask-buttons">
            <Button type="submit" kind="do" waiting={held || !valid}>
              Submit
            </Button>
            <Button
              waiting={held}
              onClick={() =>
                send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "elicitation", action: "decline" })
              }
            >
              Decline
            </Button>
            <Button
              waiting={held}
              onClick={() =>
                send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "elicitation", action: "cancel" })
              }
            >
              Cancel
            </Button>
          </div>
          <PromptFooter state={state} />
        </>
      )}
    </form>
  );
}

/** Parses and normalizes an elicitation URL: strictly http/https and never embedded credentials. */
function parseElicitationUrl(raw: string | undefined): URL | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function UrlElicitationPrompt(
  props: {
    prompt: Extract<MacPrompt, { kind: "elicitation" }>;
    send: (wire: MacPromptWireAnswer) => void;
  } & PromptStateProps,
) {
  const { prompt, send } = props;
  const titleId = useId();
  const state = props.state ?? "idle";
  const busy = state === "sending";
  const held = busy || Boolean(props.waits);
  const title = prompt.title || prompt.displayName || `${prompt.serverName} needs your input`;
  const intro = [prompt.description, prompt.message].filter(Boolean).join("\n\n");
  // Only http: and https: URLs without embedded credentials may ever be shown or opened.
  const parsed = parseElicitationUrl(prompt.url);
  const blocked = Boolean(prompt.url && !parsed);
  const safe = parsed?.href;
  const originLabel = parsed
    ? `${parsed.origin}${parsed.protocol === "http:" ? " (unencrypted HTTP)" : ""}`
    : undefined;
  const openLink = () => {
    if (!safe) return;
    if (window.thisMac?.browser) void window.thisMac.browser.open(safe);
    else window.open(safe, "_blank", "noopener,noreferrer");
  };
  const body = (
    <>
      {intro && <p>{intro}</p>}
      {originLabel ? (
        <p className="mac-url-host" title={safe}>
          {originLabel}
        </p>
      ) : (
        blocked && <p className="error">Blocked unsafe link.</p>
      )}
    </>
  );
  return (
    <section className="ask mac-elicitation" aria-labelledby={titleId} aria-busy={busy}>
      <div className="ask-head">
        <span className="ask-icon">
          <Icon name="globe" size={15} />
        </span>
        <div className="ask-words">
          <span className="pick-header">{prompt.serverName}</span>
          <h2 id={titleId}>{title}</h2>
          {!props.onBox && body}
        </div>
      </div>
      {props.onBox && (intro || prompt.url) && <AskScroll>{body}</AskScroll>}
      {state === "sent" || state === "already" ? (
        <Closed state={state} />
      ) : (
        <>
          <div className="ask-buttons">
            {safe && (
              <Button waiting={held} onClick={openLink}>
                Open link
              </Button>
            )}
            {!blocked && (
              <Button
                kind="do"
                waiting={held}
                onClick={() =>
                  send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "elicitation", action: "accept" })
                }
              >
                Done
              </Button>
            )}
            <Button
              waiting={held}
              onClick={() =>
                send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "elicitation", action: "decline" })
              }
            >
              Decline
            </Button>
            <Button
              waiting={held}
              onClick={() =>
                send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "elicitation", action: "cancel" })
              }
            >
              Cancel
            </Button>
          </div>
          <PromptFooter state={state} />
        </>
      )}
    </section>
  );
}

function DialogPrompt(
  props: {
    prompt: Extract<MacPrompt, { kind: "dialog" }>;
    send: (wire: MacPromptWireAnswer) => void;
  } & PromptStateProps,
) {
  const { prompt, send } = props;
  const titleId = useId();
  const state = props.state ?? "idle";
  const busy = state === "sending";
  const held = busy || Boolean(props.waits);
  const described = prompt.options.filter((opt) => opt.description);
  const body = (
    <>
      {prompt.message && <p>{prompt.message}</p>}
      {described.length > 0 && (
        <dl className="ask-rows">
          {described.map((opt) => (
            <div key={opt.id}>
              <dt>{opt.label}</dt>
              <dd>{opt.description}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
  return (
    <section className="ask mac-dialog" aria-labelledby={titleId} aria-busy={busy}>
      <div className="ask-head">
        <span className="ask-icon">
          <Icon name="chat" size={15} />
        </span>
        <div className="ask-words">
          <h2 id={titleId}>{prompt.title}</h2>
          {!props.onBox && prompt.message && <p>{prompt.message}</p>}
        </div>
      </div>
      {props.onBox && (prompt.message || described.length > 0) ? (
        <AskScroll>{body}</AskScroll>
      ) : (
        !props.onBox &&
        described.length > 0 && (
          <dl className="ask-rows">
            {described.map((opt) => (
              <div key={opt.id}>
                <dt>{opt.label}</dt>
                <dd>{opt.description}</dd>
              </div>
            ))}
          </dl>
        )
      )}
      {state === "sent" || state === "already" ? (
        <Closed state={state} />
      ) : (
        <>
          <div className="ask-buttons">
            {prompt.options.map((opt, idx) => (
              <Button
                key={opt.id}
                kind={idx === 0 ? "do" : "other"}
                waiting={held}
                onClick={() =>
                  send({
                    [MAC_PROMPT_WIRE_TAG]: 1,
                    kind: "dialog",
                    behavior: "completed",
                    optionId: opt.id,
                    optionLabel: opt.label,
                  })
                }
              >
                {opt.label}
              </Button>
            ))}
            <Button
              waiting={held}
              onClick={() =>
                send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "dialog", behavior: "cancelled" })
              }
            >
              Cancel
            </Button>
          </div>
          <PromptFooter state={state} />
        </>
      )}
    </section>
  );
}
