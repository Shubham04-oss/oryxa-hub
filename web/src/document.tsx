// What the agent wrote for the person: a card under the reply that made or changed it, and in the panel
// the list of them all or one of them, with its versions.
import type { EveMessage } from "eve/react";
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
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
import { datesIn } from "./data/settings.ts";
import { AgentText } from "./markdown.tsx";
import { Menu } from "./menu.tsx";
import { ToolSheet, useFocusKept, usePanel } from "./panel.tsx";
import { field } from "./tool-row.tsx";
import {
  Button,
  Icon,
  IconButton,
  Loaded,
  NotAvailable,
  Notice,
  PanelCard,
  useFresh,
} from "./ui.tsx";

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

export function DocumentCard({ doc }: { doc: Kept }) {
  const { openDocument } = usePanel();
  const titleId = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each version.
  useEffect(() => void documentsChanged(), [doc.version]);
  return (
    <section className="ask" aria-labelledby={titleId}>
      <div className="ask-head">
        <span className="ask-icon">
          <Icon name="page" size={15} />
        </span>
        <div className="ask-words">
          <h2 id={titleId}>{doc.title}</h2>
          <p>{`Version ${doc.version}`}</p>
        </div>
      </div>
      <div className="ask-buttons">
        <Button onClick={({ currentTarget }) => openDocument(doc, currentTarget)}>Open</Button>
      </div>
    </section>
  );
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
  const isComing = !!picked && !picked.no;
  const copy = () =>
    navigator.clipboard.writeText(body).then(
      () => setCopied("yes"),
      () => setCopied("no"),
    );
  return (
    <div {...kept}>
      <ToolSheet
        title={title}
        onClose={props.onClose}
        bar={
          <div className="doc-bar">
            <IconButton label="All documents" icon="back" onClick={props.onBack} />
            {newest && (
              <>
                <Menu
                  label="Document versions"
                  width={216}
                  trigger={
                    <Button
                      small
                      // Grey as one that waits, yet it opens: the person may want another by now.
                      className={isComing ? "waiting" : undefined}
                      aria-busy={isComing || undefined}
                      aria-label={`Version ${n}${older ? ` of ${newest.version}` : ""}. Switch version`}
                    >
                      {`Version ${n}`}
                      <Icon name="chevron" size={12} />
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
                <Button small onClick={copy}>
                  {copied === "yes" ? "Copied" : "Copy"}
                </Button>
                <Button
                  small
                  title="Download as Markdown"
                  onClick={() => save(new Blob([body], { type: "text/markdown" }), fileName(title))}
                >
                  Download
                </Button>
              </>
            )}
          </div>
        }
      >
        <p className="sr-only" role="status">
          {/* For an older one too: its notice comes with its words in it, which is not read out. */}
          {newest && `Showing Version ${n}.`}
        </p>
        <p className="sr-only" role="status">
          {copied === "yes" && "Copied to clipboard."}
        </p>
        <div className="doc-scroll">
          <h2>{title}</h2>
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
              <div className="message-body selectable doc-body">
                {/* ponytail: read in one go, and the window waits. In node, on a busy server, a report of
                  200,000 characters took 1.2 to 3.4 s, one with no blank line 5 to 7.7 s, and one of
                  20,000 0.1 s. Read it in parts if agents come to write such long ones. */}
                <AgentText text={body} />
              </div>
            )}
          </Loaded>
        </div>
      </ToolSheet>
    </div>
  );
}
