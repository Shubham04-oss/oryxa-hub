// The files a person sends: eve keeps each on their cloud computer and gives it to the model from
// there. Here is what the model and the person are told when that did not work out.
import { posix } from "node:path";
import {
  defineHarness,
  type EveModelMessage,
  type RenderAttachment,
} from "eve/experimental/harness";
import type { SentFile } from "#lib/mac-link.ts";

/** What the page is told of a file: it never reached the computer, or was too long to be read whole. */
export type MissedFile = { readonly name: string; readonly why: "not_stored" | "not_read" };

/** The files that did not reach the computer, by session and path: whether the person was told. */
// ponytail: in memory, so a hub restart forgets them: the agent then finds no file where it looks.
const notStored = new Map<string, { told: boolean }>();
/** What each session's person is still to be told. */
const untold = new Map<string, MissedFile[]>();

const keyOf = (session: string, path: string) => `${session} ${path}`;

const KEPT = "/workspace/.eve/attachments/";
/** Whether eve keeps `path` for the model: a file someone sent, or a picture from a tool. */
export const isSentFile = (path: string) => path.startsWith(KEPT);

/** eve keeps each under the beginning of its hash: by that and its name a Mac asks for it (mac-link.ts). */
export function sentFile(path: string, type: string): SentFile | undefined {
  const [, id, name] = /^([\da-f]{16})\/([^/]+)$/.exec(path.replace(KEPT, "")) ?? [];
  return isSentFile(path) && id && name ? { id, name, type } : undefined;
}
export const pathOf = ({ id, name }: SentFile) => `${KEPT}${id}/${name}`;

export function fileStored(session: string, path: string, stored: boolean): void {
  if (stored) notStored.delete(keyOf(session, path));
  else notStored.set(keyOf(session, path), { told: false });
}

const tell = (session: string, file: MissedFile) =>
  untold.set(session, [...(untold.get(session) ?? []), file]);

/** What the person of a session is to be told of their files, once. */
export function missedFiles(session: string): readonly MissedFile[] {
  const files = untold.get(session) ?? [];
  untold.delete(session);
  return files;
}

/** What the model is told of a file that did not reach the computer; undefined of any other. */
function notStoredText(session: string, path: string, isTheirs: boolean): string | undefined {
  const file = notStored.get(keyOf(session, path));
  if (!file) return undefined;
  const name = posix.basename(path);
  const text = `The file ${name} did not reach your cloud computer, which did not answer: there is no file to open.`;
  if (!isTheirs) return text;
  if (!file.told) tell(session, { name, why: "not_stored" });
  file.told = true;
  return `${text} Tell the person so first, and that they can send it again.`;
}

/** eve's own way with a file, except where the computer does not have it or does not answer. */
// ponytail: eve would also hand sound and video to a Gemini model; here every model gets their names.
const renderer =
  (session: string, toMac: boolean): RenderAttachment =>
  async (file, read) => {
    if (file.storage !== "sandbox") {
      const name = `${file.filename ?? "file"} (${file.mediaType})`;
      return { kind: "inline", fallback: `Attachment ${name} could not be loaded from storage.` };
    }
    const text =
      notStoredText(session, file.path, file.source === "user") ??
      `Attached file ${file.path} (${file.mediaType})`;
    // The Mac fetches what its agent gets, so nothing is read, or waited for, here (`askedIn`).
    if (!file.canInline || (toMac && file.source === "user")) return { kind: "note", text };
    // A computer that does not answer fails this read, which would end the turn, and every one after.
    const bytes = await read().catch(() => null);
    return bytes
      ? { kind: "inline", label: text, fallback: text }
      : { kind: "note", text: `${text} It cannot be opened just now.` };
  };

/** eve's words where it took the files out of the newest message, to fit the rest in the model. */
const OMITTED = /^\[eve: a file in this message was omitted during context compaction\b.*\]$/;

/** `message` with the names and places of the files that eve took out of `original`. */
function withPlaces(session: string, message: EveModelMessage, original?: EveModelMessage) {
  if (message.role !== "user" || typeof message.content === "string") return message;
  const paths = sentFiles(original);
  const content = message.content.map((part) => {
    if (part.type !== "text" || !OMITTED.test(part.text) || paths.length === 0) return part;
    const text = paths.map((path) => {
      const missing = notStoredText(session, path, true);
      if (missing) return missing;
      tell(session, { name: posix.basename(path), why: "not_read" });
      return (
        `The file ${path} is too long to be given to you whole: you have not read any of it. Tell ` +
        "the person so first. Then read it in parts on your cloud computer, if you can open it " +
        "there, or ask for the pages that matter."
      );
    });
    return { ...part, text: text.join("\n") };
  });
  return { ...message, content };
}

/** Where the files of a person's message are; none for any other message. */
function sentFiles(message: EveModelMessage | undefined): string[] {
  if (message?.role !== "user" || typeof message.content === "string") return [];
  return message.content.flatMap((part) =>
    part.type === "file" && part.filename && isSentFile(part.filename) ? [part.filename] : [],
  );
}

export const filesHarness = defineHarness({
  async request(ctx, below) {
    const request = await below();
    // After eve's own, which the last one replaces.
    ctx.attachments?.renderWith(renderer(ctx.session.id, ctx.model.provider === "mac"));
    return request;
  },
  async compact(ctx, below) {
    const [messages, history] = await Promise.all([below(), ctx.getHistory()]);
    const newest = history.findLast((message) => sentFiles(message).length > 0);
    return messages?.map((message) => withPlaces(ctx.session.id, message, newest));
  },
});
