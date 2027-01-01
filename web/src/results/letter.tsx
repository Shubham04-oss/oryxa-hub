// An email: to whom, what it is about, all of its words and whose account it goes from. Sent, its stamp has
// the postmark with the time.
import type { EveToolPart } from "eve/react";
import { useContext } from "react";
import { Post } from "../parts/cards.tsx";
import { DatedPostmark, Stamp } from "../parts/stamp.tsx";
import { answerOf, field, type Is } from "../tool-row.tsx";
import { formatToolArgs, plainly } from "./args.ts";
import { Folded } from "./folded.tsx";
import { Acts, Answering, ArgRows, AroundIt, type Doing, Stands } from "./result.tsx";

type Kind = "send" | "reply" | "forward" | "draft" | "redraft";
const LETTERS: Record<string, Kind> = {
  gmail__GMAIL_SEND_EMAIL: "send",
  gmail__GMAIL_REPLY_TO_THREAD: "reply",
  gmail__GMAIL_FORWARD_MESSAGE: "forward",
  gmail__GMAIL_CREATE_EMAIL_DRAFT: "draft",
  gmail__GMAIL_UPDATE_DRAFT: "redraft",
};
export const isLetter = (name: string) => Object.hasOwn(LETTERS, name);

const SENT: Record<Is, string> = {
  asks: "Not sent yet",
  works: "Sending",
  done: "Sent",
  failed: "Did not work",
  left: "Not sent",
};
const KEPT: Record<Is, string> = {
  asks: "Not saved yet",
  works: "Saving",
  done: "In your drafts",
  failed: "Did not work",
  left: "Not saved",
};
const UNNAMED: Record<Kind, string> = {
  send: "No subject",
  reply: "An answer",
  forward: "A mail passed on",
  draft: "No subject",
  redraft: "One of your drafts",
};

/** A list of anything but words keeps a row of its own, and so does an empty one, as the Inbox has it. */
const said = (value: unknown) => {
  if (typeof value === "string") return value === "[]" ? "" : value;
  return Array.isArray(value) && value.every((one) => typeof one === "string")
    ? value.join(", ")
    : "";
};
/** The first of these arguments that says something, and which one that is. */
function first(input: unknown, ...keys: string[]): [key: string | undefined, value: string] {
  const key = keys.find((one) => said(field(input, one)));
  return [key, key ? said(field(input, key)) : ""];
}

/** Each tool has its own names for these (docs.composio.dev, Gmail). One by another name keeps its row. */
const NAMES: Record<Kind, { to: readonly string[]; body: readonly string[] }> = {
  send: { to: ["recipient_email", "to"], body: ["body"] },
  reply: { to: ["recipient_email"], body: ["message_body"] },
  forward: { to: ["recipients"], body: ["additional_text"] },
  draft: { to: ["recipient_email"], body: ["body", "message_body"] },
  redraft: { to: ["recipient_email"], body: ["body", "message_body"] },
};
const NOBODY: Partial<Record<Kind, string>> = {
  draft: "nobody yet",
  redraft: "the same people as before",
};

const plain = (text: string) => text.replace(/\s+/g, " ").trim();
const textIn = (value: unknown): string =>
  typeof value === "object" && value !== null
    ? Object.values(value).map(textIn).join(" ")
    : typeof value === "string"
      ? value
      : "";

/** The call by which another agent of the person's wrote the words of this letter, if one did. */
export function writtenBy(
  { name, input }: Pick<EveToolPart, "name" | "input">,
  calls: readonly EveToolPart[],
): EveToolPart | undefined {
  const words = isLetter(name) && plain(first(input, ...NAMES[LETTERS[name]].body)[1]);
  // A few words are anybody's.
  if (!words || words.length < 24) return undefined;
  return calls.findLast(
    ({ name, output }) => name === "ask_agent" && plain(textIn(output)).includes(words),
  );
}

/** What the mail that is answered or passed on is about, if the agent read it in this chat. */
function subjectOf(id: string, calls: readonly EveToolPart[]): string {
  const find = (value: unknown, depth = 0): string => {
    if (depth > 6 || typeof value !== "object" || value === null) return "";
    const ids = ["threadId", "thread_id", "messageId", "message_id", "id"];
    const subject = said(field(value, "subject"));
    if (subject && ids.some((key) => field(value, key) === id)) return subject;
    for (const inner of Object.values(value)) {
      const found = find(inner, depth + 1);
      if (found) return found;
    }
    return "";
  };
  for (const { output } of calls.toReversed()) {
    const found = find(answerOf(output));
    if (found) return found;
  }
  return "";
}

/** Where Gmail shows it, once it has given it an id. */
function addressIn(output: unknown): string | undefined {
  const answer = answerOf(output);
  const id = said(field(answer, "threadId")) || said(field(answer, "id"));
  return /^[\w-]+$/.test(id) ? `https://mail.google.com/mail/u/0/#all/${id}` : undefined;
}

export function Letter({ doing }: { doing: Doing }) {
  const { agent, crew, calls, zone } = useContext(AroundIt);
  const { name, input, is, asked, at } = doing;
  const kind = LETTERS[name];
  const [toKey, one] = first(input, ...NAMES[kind].to);
  const to = [one, said(field(input, "extra_recipients"))].filter(Boolean).join(", ");
  const copies = (["cc", "bcc"] as const).flatMap((key) => {
    const whom = said(field(input, key));
    return whom ? [{ key, label: key === "cc" ? "Cc" : "Bcc", whom }] : [];
  });
  // These two take the subject of the mail that they go on from, and none of their own.
  const goesOn = kind === "reply" || kind === "forward";
  const [subjectKey, subject] = goesOn ? [undefined, ""] : first(input, "subject");
  const [bodyKey, body] = first(input, ...NAMES[kind].body);
  const [idKey, id] = first(input, "thread_id", "message_id");
  const about = subject || (id && subjectOf(id, calls));
  const shown = new Set([
    ...[toKey, subjectKey, bodyKey, ...copies.map(({ key }) => key)],
    ...(said(field(input, "extra_recipients")) ? ["extra_recipients"] : []),
    ...(about && !subject ? [idKey] : []),
  ]);
  const rest = formatToolArgs(input).filter(
    ({ key, value }) =>
      // Whose account it is, is said above, and one without markup needs no word of that.
      !shown.has(key) &&
      !(key === "user_id" && value === "me") &&
      !(key === "is_html" && value === "No"),
  );
  const writer = field(writtenBy(doing, calls)?.input, "id");
  const by = crew.find((one) => writer !== undefined && one.id === writer) ?? agent;
  const isKept = kind === "draft" || kind === "redraft";
  const words = (isKept ? KEPT : SENT)[is];
  const link = is === "done" && !isKept ? addressIn(doing.output) : undefined;
  const again = kind === "forward" ? `Fwd: ${about}` : `Re: ${about.replace(/^re:\s*/i, "")}`;
  const title = plainly(subject || (about ? again : UNNAMED[kind]));
  const text = (
    <div className="letter-words selectable">
      {plainly(body)
        .split(/\n{2,}/)
        .map((lines, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a paragraph has no other name than its place.
          <p key={index}>{lines}</p>
        ))}
    </div>
  );
  return (
    <Post
      open={is === "asks" || is === "left"}
      className="result letter"
      aria-label={asked?.title ?? (to ? `Email to ${to}` : "An email")}
      aria-busy={asked?.state === "sending" || undefined}
    >
      <header className="letter-top">
        <div>
          <h2 className="selectable">{title}</h2>
          {(to || !copies.length || kind === "redraft") && (
            <p className={is === "asks" ? undefined : "cut"}>
              To <span className="selectable">{plainly(to) || NOBODY[kind] || "nobody"}</span>
            </p>
          )}
          {copies.map(({ key, label, whom }) => (
            <p key={key} className={is === "asks" ? undefined : "cut"}>
              {label} <span className="selectable">{plainly(whom)}</span>
            </p>
          ))}
          <p>From your Gmail</p>
        </div>
        {by && (
          <Stamp agent={by} size="m">
            {is === "done" && !isKept && at && <DatedPostmark at={at} zone={zone} />}
          </Stamp>
        )}
      </header>
      {/* Before a yes all of it is there: nobody sends what they have not seen. */}
      {body && (is === "asks" ? text : <Folded text={body}>{text}</Folded>)}
      {kind === "forward" && is === "asks" && (
        <p className="result-line">The whole mail goes along, with any files it has.</p>
      )}
      <ArgRows rows={rest} />
      {/* What the app itself calls the thing with that id. */}
      {asked?.line && <p className="result-line selectable">{plainly(asked.line)}</p>}
      {doing.why && <p className="result-line">{doing.why}</p>}
      <footer className="letter-foot">
        <Stands is={is}>{words}</Stands>
        {asked && <Acts asked={asked} />}
        {link && (
          <div className="result-acts">
            <a className="btn other" data-size="34" href={link} target="_blank" rel="noreferrer">
              Open in Gmail
            </a>
          </div>
        )}
      </footer>
      <Answering state={asked?.state} />
    </Post>
  );
}
