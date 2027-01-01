// The files of the open chat, as a tool: what its agent made and what the person sent, by the chat's own
// messages, and the documents its jobs wrote. Under them is every other document that was written for them.
// One is picked, and the foot is about that one.
import type { EveMessage } from "eve/react";
import { useEffect, useRef, useState } from "react";
import { useAgent } from "./agents.tsx";
import { useSession } from "./auth.tsx";
import { fileName, type Kept, listDocuments, readDocument } from "./data/documents.ts";
import { type GivenFile, save } from "./data/files.ts";
import { documentsIn } from "./document.tsx";
import { factsOf, filesIn, useDownload } from "./file-card.tsx";
import { useLast } from "./last.ts";
import { OfChat, ToolEmpty, ToolFoot, ToolSheet, usePanel } from "./panel.tsx";
import { drawingOf } from "./parts/about.ts";
import { FileSheet } from "./parts/cards.tsx";
import { sizeOf } from "./parts/file.tsx";
import { Button, Icon, Loading, Unreachable } from "./ui.tsx";

type Sent = { name: string; type: string; size?: number };
/** `id` is its path, the document's own, or where it was sent. */
export type ChatFile = { id: string; name: string } & (
  | { given: GivenFile; doc?: undefined; sent?: undefined }
  | { doc: Kept; given?: undefined; sent?: undefined }
  | { sent: Sent; given?: undefined; doc?: undefined }
);

/** The newest first, each as it was last. `more` are documents that no message here wrote: those of jobs. */
export function filesOf(
  messages: readonly EveMessage[],
  more: readonly Kept[] = [],
): { made: ChatFile[]; sent: ChatFile[] } {
  const made = new Map<string, ChatFile>();
  const add = (one: ChatFile) => {
    // One that was changed since is as new as that.
    made.delete(one.id);
    made.set(one.id, one);
  };
  const sent: ChatFile[] = [];
  for (const { id, role, parts } of messages) {
    if (role === "user") {
      const its = parts.flatMap((part, at) => {
        if (part.type !== "file") return [];
        const { filename: name = "File", mediaType: type, size } = part;
        return [{ id: `${id} ${at}`, name, sent: { name, type, size } }];
      });
      sent.unshift(...its);
      continue;
    }
    for (const given of filesIn(parts)) add({ id: given.path, name: given.name, given });
    for (const doc of documentsIn(parts)) add({ id: doc.id, name: doc.title, doc });
  }
  for (const doc of more)
    if (!made.has(doc.id)) made.set(doc.id, { id: doc.id, name: doc.title, doc });
  return { made: [...made.values()].reverse(), sent };
}

/** "PDF", for a file nobody says the size of. */
const kindOf = (name: string) => /\.(\w{1,5})$/.exec(name)?.[1].toUpperCase();
const lineOf = ({ name, given, doc, sent }: ChatFile) =>
  doc
    ? `Document, version ${doc.version}`
    : given
      ? factsOf(given)
      : sent?.size === undefined
        ? kindOf(name)
        : sizeOf(sent.size);

/** A part of the chat that is not read yet, as the main one has: what is in it is on no list. */
type Earlier = { state: "idle" | "loading" | "failed"; onMore(): void };

/** Only while Files is open, with no document in front of it. */
export function FilesTool(props: { read: () => ReturnType<typeof filesOf>; earlier?: Earlier }) {
  return (
    <OfChat view="files" not={!!usePanel().document}>
      {() => <Files {...props.read()} earlier={props.earlier} />}
    </OfChat>
  );
}

export function Files(props: ReturnType<typeof filesOf> & { earlier?: Earlier }) {
  const { made, sent, earlier } = props;
  const { name } = useAgent();
  const person = useSession().person?.id ?? "";
  const [load, retry] = useLast("documents", person, listDocuments);
  const others = (load.state === "ready" ? load.data : [])
    .filter(({ id }) => !made.some((one) => one.id === id))
    .map((doc): ChatFile => ({ id: doc.id, name: doc.title, doc }));
  const here = made.length + sent.length;
  /** How many there were as they asked for earlier ones. A part without any leads on to the one before it. */
  const [from, setFrom] = useState<number>();
  const isLooking = from === here && !!earlier && earlier.state !== "failed";
  const isNext = isLooking && earlier.state === "idle";
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each part.
  useEffect(() => {
    if (isNext) earlier?.onMore();
  }, [isNext]);
  const { begins, closeDocuments } = usePanel();
  const [picked, setPicked] = useState(begins?.at);
  const list = useRef<HTMLDivElement>(null);
  const all = [...made, ...sent, ...others];
  const one = all.find(({ id }) => id === picked) ?? all[0];
  const ids = useRef<string[]>([]);
  ids.current = all.map(({ id }) => id);
  // Asked for by its step, or left by the document that was read.
  useEffect(() => {
    if (!begins) return;
    setPicked(begins.at);
    const at = ids.current.indexOf(begins.at);
    const sheet = list.current?.querySelectorAll("button")[at];
    sheet?.scrollIntoView({ block: "nearest" });
    // Unless the person took the keyboard elsewhere.
    if (document.activeElement?.matches("body, .doc-panel")) sheet?.focus();
  }, [begins]);
  const pile = (title: string, files: readonly ChatFile[]) =>
    files.length > 0 && (
      <section aria-label={title}>
        <h3 className="tool-part">{title}</h3>
        <div className="file-pile">
          {files.map((file) => (
            <FileSheet
              key={file.id}
              name={file.name}
              line={lineOf(file)}
              drawing={file.doc ? drawingOf(file.name) : drawingOf(file.name, file.sent?.type)}
              picked={file === one}
              onPick={() => setPicked(file.id)}
            />
          ))}
        </div>
      </section>
    );
  const further = earlier && (
    <>
      <Button
        kind="quiet"
        waiting={isLooking}
        onClick={() => {
          setFrom(here);
          earlier.onMore();
        }}
      >
        Look further back
      </Button>
      {earlier.state === "failed" && (
        <p className="error" role="alert">
          Could not load it. Try again.
        </p>
      )}
    </>
  );
  return (
    <ToolSheet
      title="Files"
      // Nobody knows how many while a part of it is not read.
      more={here && !earlier ? `${here} in this chat` : undefined}
      foot={one && <Foot key={one.id} file={one} />}
      onClose={closeDocuments}
    >
      {all.length ? (
        <div className="file-piles" ref={list}>
          {pile(`${name} made`, made)}
          {pile("You sent", sent)}
          {further}
          {pile(earlier ? "From before, and your other chats" : "From your other chats", others)}
          {load.state === "unreachable" && <Unreachable onRetry={retry} />}
        </div>
      ) : load.state === "loading" ? (
        <Loading />
      ) : load.state === "unreachable" ? (
        <Unreachable onRetry={retry} />
      ) : (
        <ToolEmpty
          title={earlier ? "No files lately" : "No files here yet"}
          line={
            earlier
              ? "An earlier part of this chat has not been looked through."
              : `What you send, and what ${name} makes in this chat, shows here.`
          }
        >
          {further}
        </ToolEmpty>
      )}
    </ToolSheet>
  );
}

const face = (
  <span className="round-place">
    <Icon name="page" size={16} pen={1.7} />
  </span>
);

function Foot({ file }: { file: ChatFile }) {
  if (file.given) return <GivenFoot file={file.given} />;
  if (file.doc) return <DocumentFoot doc={file.doc} />;
  // The person has it, and the hub gives none back that they sent.
  return <ToolFoot face={face} title={file.name} line={lineOf(file)} />;
}

function GivenFoot({ file }: { file: GivenFile }) {
  const { get, busy, says, asleep, why } = useDownload(file);
  return (
    <ToolFoot face={face} title={file.name} line={why ?? factsOf(file)} loud={!!why && !asleep}>
      <Button size={34} kind="do" waiting={busy} onClick={get}>
        {says}
      </Button>
    </ToolFoot>
  );
}

function DocumentFoot({ doc }: { doc: Kept }) {
  const { openDocument } = usePanel();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const get = () => {
    setBusy(true);
    setFailed(false);
    readDocument(doc.id)
      .then(({ title, body }) => save(new Blob([body], { type: "text/markdown" }), fileName(title)))
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  return (
    <ToolFoot
      face={face}
      title={doc.title}
      line={failed ? "Could not download it. Try again." : `Document, version ${doc.version}`}
      loud={failed}
    >
      <Button size={34} onClick={({ currentTarget }) => openDocument(doc, currentTarget)}>
        Open
      </Button>
      <Button size={34} kind="do" waiting={busy} onClick={get}>
        {busy ? "Getting it…" : "Download"}
      </Button>
    </ToolFoot>
  );
}
