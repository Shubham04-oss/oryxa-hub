// What the person's own Claude or Codex waits for on their Mac: questions with choices, a plan to approve, a
// form or a link that a server of theirs asks for, and the app's own questions. All in the look of a result.
import { type ReactNode, useId, useState } from "react";
import { type OnBox, Questions, type Said } from "./choice.tsx";
import {
  encodeMacPromptAnswer,
  MAC_PROMPT_WIRE_TAG,
  type MacPrompt,
  type MacPromptWireAnswer,
  MOST_ANSWER,
  MOST_FEEDBACK,
} from "./data/mac-prompt.ts";
import { AgentText } from "./markdown.tsx";
import { Select } from "./menu.tsx";
import { Sign } from "./parts/sign.tsx";
import { Answering } from "./results/result.tsx";
import { type Answer, type AnswerState, Button, Closed, type IconName, Switch } from "./ui.tsx";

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

/** What it is, who asks and the question, over what a card holds. */
function Top(props: { icon: IconName; id: string; title: string; from?: string }) {
  return (
    <header className="card-top">
      <span className="round-place">
        <Sign name={props.icon} size={18} pen={1.7} />
      </span>
      <div className="card-top-says">
        <h2 id={props.id}>{props.title}</h2>
        {props.from && <p>{props.from}</p>}
      </div>
    </header>
  );
}

/** The buttons, the one that does it last, or that nothing waits for them any more. */
function Foot({ state, children }: { state: AnswerState; children: ReactNode }) {
  if (state === "sent" || state === "already") return <Closed state={state} />;
  return (
    <>
      <div className="result-acts">{children}</div>
      <Answering state={state} />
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
    send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "question", answers });
  };
  return (
    <Questions
      asks={prompt.questions}
      previewFormat={prompt.previewFormat}
      most={MOST_ANSWER}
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
  const approve = (mode: "acceptEdits" | "default") =>
    send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "plan", decision: "approve", mode });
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
    <section
      className="post result"
      data-open="true"
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
    >
      <Top icon="page" id={titleId} title="Approve this plan?" />
      {planText && (
        <div className="message-body selectable mac-plan">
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
      {state !== "sent" && state !== "already" && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!held) reject();
          }}
        >
          <input
            className="field"
            aria-label="Feedback for changes"
            placeholder="Optional feedback for changes"
            maxLength={MOST_FEEDBACK}
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
          />
        </form>
      )}
      <Foot state={state}>
        <Button size={34} waiting={held} onClick={reject}>
          Request changes
        </Button>
        <Button size={34} waiting={held} onClick={() => approve("default")}>
          Approve (ask before edits)
        </Button>
        <Button kind="do" size={34} waiting={held} onClick={() => approve("acceptEdits")}>
          Approve and apply edits
        </Button>
      </Foot>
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
              <span className="mac-form-label">
                {label}
                {isReq && (
                  <span className="mac-form-req" aria-hidden="true">
                    *
                  </span>
                )}
              </span>
              {description && <span className="caption">{description}</span>}
              <Select
                label={label}
                value={typeof val === "string" ? val : ""}
                options={[
                  ...(isReq ? [] : [{ id: "", name: "None" }]),
                  ...options.map((opt) => ({ id: opt.key, name: opt.label })),
                ]}
                onPick={(picked) => setValues((now) => ({ ...now, [key]: picked }))}
                side="top"
                find={options.length > 8}
              />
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
              maxLength={Math.min(asNumber(prop.maxLength) ?? MOST_ANSWER, MOST_ANSWER)}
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
      className="post result"
      data-open="true"
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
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
      <Top icon="apps" id={titleId} title={title} from={prompt.serverName} />
      {fields}
      <Foot state={state}>
        <Away held={held} send={send} />
        <Button type="submit" kind="do" size={34} waiting={held || !valid}>
          Submit
        </Button>
      </Foot>
    </form>
  );
}

/** The two ways out of what a server asks for: it hears a no, or that the question was closed. */
function Away({ held, send }: { held: boolean; send: (wire: MacPromptWireAnswer) => void }) {
  const say = (action: "decline" | "cancel") =>
    send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "elicitation", action });
  return (
    <>
      <Button size={34} waiting={held} onClick={() => say("cancel")}>
        Cancel
      </Button>
      <Button size={34} waiting={held} onClick={() => say("decline")}>
        Decline
      </Button>
    </>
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
  const address = safe && `${safe}${parsed?.protocol === "http:" ? " (unencrypted HTTP)" : ""}`;
  const openLink = () => {
    if (!safe) return;
    if (window.thisMac?.browser) void window.thisMac.browser.open(safe);
    else window.open(safe, "_blank", "noopener,noreferrer");
  };
  return (
    <section
      className="post result"
      data-open="true"
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
    >
      <Top icon="globe" id={titleId} title={title} from={prompt.serverName} />
      {intro && <p className="result-line selectable">{intro}</p>}
      {/* All of the address: its site alone could be made to look like another. */}
      {address ? (
        <div className="result-code selectable">
          <p>
            <code className="mac-url">{address}</code>
          </p>
        </div>
      ) : (
        blocked && <p className="error">Blocked unsafe link.</p>
      )}
      <Foot state={state}>
        <Away held={held} send={send} />
        {!blocked && (
          <Button
            kind={safe ? "other" : "do"}
            size={34}
            waiting={held}
            onClick={() =>
              send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "elicitation", action: "accept" })
            }
          >
            Done
          </Button>
        )}
        {safe && (
          <Button kind="do" size={34} waiting={held} onClick={openLink}>
            Open link
          </Button>
        )}
      </Foot>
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
  const [first, ...others] = prompt.options;
  const pick = (opt: (typeof prompt.options)[number], kind: "do" | "other") => (
    <Button
      key={opt.id}
      kind={kind}
      size={34}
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
  );
  return (
    <section
      className="post result"
      data-open="true"
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
    >
      <Top icon="chat" id={titleId} title={prompt.title} />
      {prompt.message && <p className="result-line selectable">{prompt.message}</p>}
      {described.length > 0 && (
        <dl className="result-rows">
          {described.map((opt) => (
            <div key={opt.id}>
              <dt>{opt.label}</dt>
              <dd>{opt.description}</dd>
            </div>
          ))}
        </dl>
      )}
      <Foot state={state}>
        <Button
          size={34}
          waiting={held}
          onClick={() => send({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "dialog", behavior: "cancelled" })}
        >
          Cancel
        </Button>
        {others.map((opt) => pick(opt, "other"))}
        {first && pick(first, "do")}
      </Foot>
    </section>
  );
}
