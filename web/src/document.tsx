// What the agent wrote for the person: a card under the reply that made or changed it, and in the panel
// the list of them all or one of them, with its versions.
import type { EveMessage } from "eve/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useAgents } from "./agents.tsx";
import {
  documentChanges,
  documentsChanged,
  fileName,
  type Kept,
  listDocuments,
  type Opened,
  readDocument,
} from "./data/documents.ts";
import { save } from "./data/files.ts";
import { useWriter } from "./data/jobs.ts";
import { datesIn } from "./data/settings.ts";
import { AgentText } from "./markdown.tsx";
import { Menu } from "./menu.tsx";
import { ToolSheet, useFocusKept, usePanel } from "./panel.tsx";
import { field } from "./tool-row.tsx";
import { Button, Icon, Loaded, NotAvailable, Notice, PanelCard, useFresh } from "./ui.tsx";

/** The documents a reply wrote or changed, each as it was last. One that it only read has no id there. */
export function documentsIn(parts: EveMessage["parts"]): Kept[] {
  const kept = new Map<string, Kept>();
  for (const part of parts) {
    if (part.type !== "tool" || part.name !== "document" || part.state !== "completed") continue;
    const [id, title, version] = ["id", "title", "version"].map((key) => field(part.output, key));
    if (typeof id !== "string" || typeof title !== "string" || typeof version !== "number")
      continue;
    kept.set(id, { id, title, version });
  }
  return [...kept.values()];
}

/** The sheet that stands for one. */
const Sheet = () => (
  <svg className="doc-sheet" width="25" height="32" viewBox="0 0 62 78" aria-hidden="true">
    <path
      className="doc-sheet-paper"
      d="M10 1H40Q44 1 47 4L58 15Q61 18 61 22V68A9 9 0 0 1 52 77H10A9 9 0 0 1 1 68V10A9 9 0 0 1 10 1Z"
    />
    <path d="M13 20H32M13 34H48M13 46H48M13 58H36" />
  </svg>
);

/** One to press, in the card of the job that wrote it or by itself. It has the keyboard back at the end. */
export function DocumentRow(props: {
  doc: Kept;
  alone?: boolean;
  onOpen: (opener: HTMLElement) => void;
}) {
  const { doc } = props;
  return (
    <button
      type="button"
      className="doc-row"
      data-alone={props.alone || undefined}
      onClick={({ currentTarget }) => props.onOpen(currentTarget)}
    >
      <Sheet />
      <span className="doc-row-words">
        <span className="cut">{doc.title}</span>{" "}
        <span className="cut doc-row-more">{`A document, version ${doc.version}`}</span>
      </span>
      <Icon name="forward" size={14} pen={2.2} />
    </button>
  );
}

export function DocumentCard({ doc }: { doc: Kept }) {
  const { openDocument } = usePanel();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each version.
  useEffect(() => void documentsChanged(), [doc.version]);
  return <DocumentRow doc={doc} alone onOpen={(opener) => openDocument(doc, opener)} />;
}

/** Reads again for a card that came: once for all of them, as a chat that opens has many at a time. */
function useCards(refresh: () => void) {
  useEffect(() => {
    let soon: ReturnType<typeof setTimeout>;
    const listen = () => {
      clearTimeout(soon);
      soon = setTimeout(refresh, 100);
    };
    documentChanges.addEventListener("change", listen);
    return () => {
      clearTimeout(soon);
      documentChanges.removeEventListener("change", listen);
    };
  }, [refresh]);
}

/** "today at 10:52", "on 24 Dec at 10:52". */
function writtenIn(timeZone: string | undefined, at: string) {
  const { day, time } = datesIn(timeZone);
  const when = Date.parse(at);
  if (!when) return "";
  const ago = (days: number) => day(Date.now() - days * 24 * 60 * 60 * 1000) === day(when);
  return `${ago(0) ? "today" : ago(1) ? "yesterday" : `on ${day(when)}`} at ${time(when)}`;
}

const whenIn = (timeZone: string | undefined, at: string) => datesIn(timeZone).when(Date.parse(at));

export function DocumentsPanel({ timeZone }: { timeZone?: string }) {
  const { document: open, openDocument, closeDocuments } = usePanel();
  // The one the person came back to the list from.
  const [last, setLast] = useState<string>();
  const place = useRef<HTMLElement>(null);
  // The keyboard starts before the bar, so that Tab goes through all of it.
  useEffect(() => {
    if (open || last) place.current?.focus();
  }, [open, last]);
  return (
    <section
      className="doc-panel"
      aria-label={open?.title ?? "Documents"}
      ref={place}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // The sidebar that lies over a small window goes by it too.
        event.preventDefault();
        closeDocuments();
      }}
    >
      {open ? (
        <Reader
          // Each time it is opened it begins anew, at the newest version.
          key={open.times}
          doc={open}
          place={place}
          timeZone={timeZone}
          onBack={() => {
            setLast(open.id);
            openDocument(undefined);
          }}
          onClose={closeDocuments}
        />
      ) : (
        <All
          last={last}
          place={place}
          timeZone={timeZone}
          onOpen={openDocument}
          onClose={closeDocuments}
        />
      )}
    </section>
  );
}

function All(props: {
  last?: string;
  place: RefObject<HTMLElement | null>;
  timeZone?: string;
  onOpen: (doc: Kept) => void;
  onClose: () => void;
}) {
  const { last, place } = props;
  const [load, retry, refresh] = useFresh(listDocuments);
  useCards(refresh);
  const row = useRef<HTMLButtonElement>(null);
  // Back from one, the keyboard goes to its row once that is here, unless the person took it elsewhere.
  useEffect(() => {
    if (load.state === "ready" && document.activeElement === place.current) row.current?.focus();
  }, [load.state, place]);
  return (
    <ToolSheet title="Files" onClose={props.onClose}>
      <div className="doc-scroll">
        <Loaded load={load} retry={retry}>
          {(all) =>
            all.length ? (
              <ul className="list">
                {all.map((doc) => (
                  <li key={doc.id}>
                    <button
                      type="button"
                      className="list-row"
                      ref={doc.id === last ? row : undefined}
                      onClick={() => props.onOpen(doc)}
                    >
                      <Icon name="page" size={15} />
                      <span className="list-row-text">
                        <span className="trunc">{doc.title}</span>
                        <span className="caption">
                          {`Version ${doc.version} · ${whenIn(props.timeZone, doc.updated)}`}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <PanelCard
                title="No documents yet"
                line="Plans, comparisons and reports your agent writes appear here."
              />
            )
          }
        </Loaded>
      </div>
    </ToolSheet>
  );
}

/** One document: its newest text, or that of a version the person picked. */
function Reader(props: {
  doc: { id: string; title: string };
  place: RefObject<HTMLElement | null>;
  timeZone?: string;
  onBack: () => void;
  onClose: () => void;
}) {
  const { id, title } = props.doc;
  const known = useRef<Opened>(undefined);
  const read = useCallback(async () => {
    const got = await readDocument(id);
    // A slower answer can be an older one.
    if (!known.current || got.version >= known.current.version) known.current = got;
    return known.current;
  }, [id]);
  const [load, retry, refresh] = useFresh(read);
  useCards(refresh);
  const newest = load.state === "ready" ? load.data : undefined;
  const [older, setOlder] = useState<{ n: number; body: string }>();
  /** The one that was picked, until it is here; `no` says why it is not. */
  const [picked, setPicked] = useState<{ n: number; no?: "gone" | "failed" }>();
  const picks = useRef(0);
  const [copied, setCopied] = useState<"yes" | "no">();
  useEffect(() => {
    if (copied !== "yes") return;
    const soon = setTimeout(() => setCopied(undefined), 2000);
    return () => clearTimeout(soon);
  }, [copied]);
  const kept = useFocusKept(() => props.place.current?.focus());
  const by = useWriter(id);
  const writer = useAgents().all?.find((one) => one.id === by);

  const pick = async (n?: number) => {
    picks.current += 1;
    const mine = picks.current;
    if (n === undefined) {
      setOlder(undefined);
      return setPicked(undefined);
    }
    setPicked({ n });
    const got = await readDocument(id, n).catch((error) =>
      error instanceof NotAvailable ? "gone" : "failed",
    );
    if (mine !== picks.current) return;
    if (typeof got === "string") return setPicked({ n, no: got });
    setOlder({ n, body: got.body });
    setPicked(undefined);
  };
  const n = older?.n ?? newest?.version;
  const body = older?.body ?? newest?.body ?? "";
  const at = newest?.versions.find((one) => one.n === n)?.at ?? newest?.updated;
  const isComing = !!picked && !picked.no;
  const copy = () =>
    navigator.clipboard.writeText(body).then(
      () => setCopied("yes"),
      () => setCopied("no"),
    );
  return (
    <div {...kept}>
      <ToolSheet title="Document" onClose={props.onClose}>
        <p className="sr-only" role="status">
          {/* For an older one too: its notice comes with its words in it, which is not read out. */}
          {newest && `Showing Version ${n}.`}
        </p>
        <p className="sr-only" role="status">
          {copied === "yes" && "Copied to clipboard."}
        </p>
        <div className="doc-view">
          <div className="doc-bar">
            <Button kind="bare" size={32} className="doc-back" onClick={props.onBack}>
              <Icon name="back" size={13} pen={2.2} />
              All documents
            </Button>
            {newest && (
              <>
                <Menu
                  label="Document versions"
                  width={216}
                  trigger={
                    <Button
                      size={32}
                      // Grey as one that waits, yet it opens: the person may want another by now.
                      className={isComing ? "doc-versions waiting" : "doc-versions"}
                      aria-busy={isComing || undefined}
                      aria-label={`Version ${n}${older ? ` of ${newest.version}` : ""}. Switch version`}
                    >
                      {`Version ${n}`}
                      <Icon name="chevron" size={12} pen={2.4} />
                    </Button>
                  }
                  items={newest.versions.map((version) => ({
                    id: String(version.n),
                    name: `Version ${version.n}`,
                    more: whenIn(props.timeZone, version.at),
                    picked: version.n === n,
                    onPick: () => void pick(version.n === newest.version ? undefined : version.n),
                  }))}
                />
                <Button size={32} onClick={copy}>
                  {copied === "yes" ? "Copied" : "Copy"}
                </Button>
                <Button
                  size={32}
                  onClick={() => save(new Blob([body], { type: "text/markdown" }), fileName(title))}
                >
                  <Icon name="down" size={13} pen={2} />
                  Download
                </Button>
              </>
            )}
          </div>
          <article className="doc-page">
            <div className="doc-text">
              <header className="selectable">
                <h1>{title}</h1>
                {at && (
                  <p className="doc-when">{`Written ${writer ? `by ${writer.name} ` : ""}${writtenIn(props.timeZone, at)}.`}</p>
                )}
              </header>
              {copied === "no" && <Notice role="alert">Could not copy.</Notice>}
              {picked?.no && (
                <Notice
                  role="alert"
                  loud={
                    picked.no === "failed"
                      ? { label: "Try again", onPick: () => void pick(picked.n) }
                      : undefined
                  }
                >
                  {picked.no === "failed"
                    ? `Could not load Version ${picked.n}.`
                    : `Version ${picked.n} is no longer available.`}
                </Notice>
              )}
              {older && newest && (
                <Notice quiet={{ label: "View latest", onPick: () => void pick() }}>
                  {`Viewing Version ${older.n} of ${newest.version}.`}
                </Notice>
              )}
              <Loaded load={load} retry={retry}>
                {() => (
                  <div className="doc-body selectable">
                    {/* ponytail: read in one go, and the window waits. In node, on a busy server, a report of
                      200,000 characters took 1.2 to 3.4 s, one with no blank line 5 to 7.7 s, and one of
                      20,000 0.1 s. Read it in parts if agents come to write such long ones. */}
                    <AgentText text={body} />
                  </div>
                )}
              </Loaded>
            </div>
          </article>
        </div>
      </ToolSheet>
    </div>
  );
}
