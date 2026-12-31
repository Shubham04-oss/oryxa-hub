// Documents written by the agent: a card under the reply that made or edited one, and a wide panel
// view beside the chat with the document's Markdown, versions, Copy, Download, and a list of all
// documents.
import type { EveMessage } from "eve/react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type DocumentCardItem,
  type DocumentDetail,
  type DocumentSummary,
  type DocumentVersion,
  documentsChanged,
  downloadDocument,
  latestVersionOf,
  listDocuments,
  onDocumentsChange,
  readDocument,
  sortedVersions,
} from "./data/documents.ts";
import { datesIn } from "./data/settings.ts";
import { AgentText } from "./markdown.tsx";
import { Menu } from "./menu.tsx";
import { useOptionalPanel, usePanel } from "./panel.tsx";
import { field } from "./tool-row.tsx";
import {
  Button,
  Icon,
  IconButton,
  type Load,
  Loading,
  NotAvailable,
  Notice,
  PanelCard,
  Unreachable,
  useAgain,
} from "./ui.tsx";

/**
 * The documents a reply created or edited, each once as it ended up last. Read-only calls and
 * unfinished or malformed tool parts are left out.
 */
export function documentsIn(parts: EveMessage["parts"]): DocumentCardItem[] {
  const docs = new Map<string, DocumentCardItem>();
  for (const part of parts) {
    if (part.type !== "tool" || part.name !== "document" || part.state !== "completed") continue;
    if (field(part.input, "action") === "read") continue;
    const [id, title, version] = ["id", "title", "version"].map((key) => field(part.output, key));
    if (typeof id !== "string" || !id.trim()) continue;
    if (typeof title !== "string" || !title.trim()) continue;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) continue;
    docs.set(id, { id, title, version });
  }
  return [...docs.values()];
}

/** A card under the agent's reply for a document it made or changed: title, version and Open. */
export function DocumentCard({
  doc,
  onOpen,
}: {
  doc: DocumentCardItem;
  onOpen?: (id: string, opener: HTMLElement | null) => void;
}) {
  const titleId = useId();
  const panel = useOptionalPanel();
  const trigger = useRef<HTMLButtonElement>(null);
  // Let an open document view or list refresh immediately when a newer version lands in chat.
  useEffect(() => {
    documentsChanged({ id: doc.id, version: doc.version, title: doc.title });
  }, [doc.id, doc.version, doc.title]);
  const open = () => {
    if (onOpen) onOpen(doc.id, trigger.current);
    else panel?.openDocument(doc.id, { title: doc.title, opener: trigger.current });
  };
  return (
    <section className="ask" aria-labelledby={titleId}>
      <div className="ask-head">
        <span className="ask-icon">
          <Icon name="page" size={15} />
        </span>
        <div className="ask-words">
          <h2 id={titleId} title={doc.title}>
            {doc.title}
          </h2>
          <p>{`Version ${doc.version}`}</p>
        </div>
      </div>
      <div className="ask-buttons">
        <Button ref={trigger} onClick={open}>
          Open
        </Button>
      </div>
    </section>
  );
}

/**
 * The Documents view inside the right-hand panel: either the list of all documents or one open
 * document beside the chat.
 */
export function DocumentsPanel({ timeZone }: { timeZone?: string }) {
  const panel = usePanel();
  const [list, setList] = useState<Load<readonly DocumentSummary[]>>({ state: "loading" });
  const listRef = useRef(list);
  listRef.current = list;
  const loadedOnce = useRef(false);
  const listSeq = useRef(0);
  // Remember which document row opened the reader so "All documents" returns focus to it.
  const returnToDoc = useRef<string | undefined>(undefined);

  const fetchList = useCallback((silent: boolean) => {
    const mine = ++listSeq.current;
    if (!silent) setList({ state: "loading" });
    listDocuments().then(
      (docs) => {
        if (mine !== listSeq.current) return;
        loadedOnce.current = true;
        setList({ state: "ready", data: docs });
      },
      (error) => {
        if (mine !== listSeq.current || silent) return;
        setList({ state: error instanceof NotAvailable ? "not-available" : "unreachable" });
      },
    );
  }, []);

  const showingList = !panel.documentId;

  useEffect(() => {
    if (!showingList) return;
    fetchList(loadedOnce.current);
  }, [showingList, fetchList]);

  useEffect(() => {
    if (!showingList) return;
    const refresh = () => {
      if (listRef.current.state === "ready") fetchList(true);
    };
    const stop = onDocumentsChange((change) => {
      if (listRef.current.state !== "ready") return;
      const existing = listRef.current.data.find((d) => d.id === change.id);
      if (!existing || existing.version < change.version) fetchList(true);
    });
    addEventListener("focus", refresh);
    const tick = setInterval(refresh, 60_000);
    return () => {
      stop();
      removeEventListener("focus", refresh);
      clearInterval(tick);
    };
  }, [showingList, fetchList]);

  useAgain(showingList && list.state === "unreachable", () => fetchList(false));

  if (panel.documentId) {
    const openId = panel.documentId;
    return (
      <DocumentView
        key={openId}
        id={openId}
        initialTitle={panel.documentTitle}
        openSeq={panel.documentOpenSeq}
        timeZone={timeZone}
        onBack={() => {
          returnToDoc.current = openId;
          panel.showDocuments();
        }}
        onClose={panel.closeDocument}
      />
    );
  }

  return (
    <DocumentsList
      load={list}
      timeZone={timeZone}
      returnToDoc={returnToDoc}
      onRetry={() => fetchList(false)}
      onOpen={(doc) => {
        returnToDoc.current = doc.id;
        panel.openDocument(doc.id, { title: doc.title });
      }}
      onClose={panel.closeDocument}
    />
  );
}

function formatWhen(iso: string, timeZone?: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return datesIn(timeZone).when(ts);
}

function DocumentsList(props: {
  load: Load<readonly DocumentSummary[]>;
  timeZone?: string;
  returnToDoc: { current: string | undefined };
  onRetry: () => void;
  onOpen: (doc: DocumentSummary) => void;
  onClose: () => void;
}) {
  const { load, timeZone, returnToDoc, onRetry, onOpen, onClose } = props;
  const headingId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const target = returnToDoc.current;
    if (!target) return;
    if (load.state !== "ready") {
      headingRef.current?.focus();
      return;
    }
    returnToDoc.current = undefined;
    const match = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>(".doc-row") ?? []),
    ].find((el) => el.dataset.docId === target);
    (match ?? headingRef.current)?.focus();
  }, [load, returnToDoc]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (document.querySelector(".popup, .dim")) return;
    event.preventDefault();
    onClose();
  };

  return (
    <section className="doc-panel" aria-labelledby={headingId} onKeyDown={onKeyDown}>
      <div className="doc-bar">
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className="doc-bar-title">
          Documents
        </h2>
        <IconButton label="Close" icon="close" onClick={onClose} />
      </div>
      {load.state === "loading" && <Loading />}
      {load.state === "unreachable" && <Unreachable onRetry={onRetry} />}
      {load.state === "not-available" && <Notice>Not available.</Notice>}
      {load.state === "ready" && load.data.length === 0 && (
        <PanelCard
          title="No documents yet"
          line="Plans, comparisons and reports your agent writes appear here."
        />
      )}
      {load.state === "ready" && load.data.length > 0 && (
        <ul className="doc-list" aria-label="Documents" ref={listRef}>
          {load.data.map((doc) => {
            const when = formatWhen(doc.updated, timeZone);
            return (
              <li key={doc.id}>
                <button
                  type="button"
                  className="doc-row"
                  data-doc-id={doc.id}
                  onClick={() => onOpen(doc)}
                >
                  <span className="doc-row-icon">
                    <Icon name="page" size={15} />
                  </span>
                  <span className="doc-row-main">
                    <span className="doc-row-title trunc" title={doc.title}>
                      {doc.title}
                    </span>
                    <span className="doc-row-meta caption">
                      {`Version ${doc.version}`}
                      {when ? ` · ${when}` : ""}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

type DocState =
  | { kind: "loading" }
  | { kind: "unreachable" }
  | { kind: "not-available" }
  | { kind: "gone" }
  | { kind: "ready"; doc: DocumentDetail };

function DocumentView(props: {
  id: string;
  initialTitle?: string;
  openSeq: number;
  timeZone?: string;
  onBack: () => void;
  onClose: () => void;
}) {
  const { id, initialTitle, openSeq, timeZone, onBack, onClose } = props;
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<DocState>({ kind: "loading" });
  const [pinnedVersion, setPinnedVersion] = useState<number>();
  const [versions, setVersions] = useState<readonly DocumentVersion[]>([]);
  const [latestVersion, setLatestVersion] = useState<number>(1);
  const [newerVersion, setNewerVersion] = useState<number>();
  const [switchingTo, setSwitchingTo] = useState<number>();
  const [switchError, setSwitchError] = useState<{ version?: number; gone: boolean }>();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [status, setStatus] = useState("");

  const liveRef = useRef(true);
  const loadSeq = useRef(0);
  const pendingVersionRef = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stateRef = useRef(state);
  stateRef.current = state;
  const pinnedRef = useRef(pinnedVersion);
  pinnedRef.current = pinnedVersion;
  const latestRef = useRef(latestVersion);
  latestRef.current = latestVersion;

  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
      clearTimeout(copyTimer.current);
    };
  }, []);

  const refreshLatest = useCallback(() => {
    if (stateRef.current.kind !== "ready") return;
    const seq = loadSeq.current;
    readDocument(id).then(
      (fresh) => {
        if (!liveRef.current || seq !== loadSeq.current) return;
        if (!fresh) {
          stateRef.current = { kind: "gone" };
          setState({ kind: "gone" });
          return;
        }
        const freshLatest = latestVersionOf(fresh);
        const freshVersions = sortedVersions(fresh);
        setVersions(freshVersions);
        if (pinnedRef.current === undefined) {
          const updated = freshLatest > latestRef.current;
          latestRef.current = freshLatest;
          stateRef.current = { kind: "ready", doc: fresh };
          setLatestVersion(freshLatest);
          setState({ kind: "ready", doc: fresh });
          if (updated) setStatus(`Updated to Version ${freshLatest}.`);
          return;
        }
        // Keep the older version undisturbed while surfacing the new latest version.
        if (freshLatest > latestRef.current) {
          latestRef.current = freshLatest;
          setLatestVersion(freshLatest);
          setNewerVersion(freshLatest);
        } else if (freshLatest > pinnedRef.current) {
          latestRef.current = freshLatest;
          setLatestVersion(freshLatest);
        }
      },
      // Ignore transient background refresh failures so the open text stays readable.
      () => undefined,
    );
  }, [id]);

  const loadDoc = useCallback(
    (
      targetVersion: number | undefined,
      opts: { keepCurrent?: boolean; announce?: boolean } = {},
    ) => {
      const mine = ++loadSeq.current;
      setCopyError(false);
      setCopied(false);
      clearTimeout(copyTimer.current);
      if (opts.keepCurrent && stateRef.current.kind === "ready") {
        setSwitchingTo(targetVersion ?? latestRef.current);
        setSwitchError(undefined);
      } else {
        stateRef.current = { kind: "loading" };
        setState({ kind: "loading" });
        setSwitchingTo(undefined);
        setSwitchError(undefined);
      }
      readDocument(id, targetVersion).then(
        (doc) => {
          if (!liveRef.current || mine !== loadSeq.current) return;
          setSwitchingTo(undefined);
          if (!doc) {
            if (
              targetVersion !== undefined &&
              opts.keepCurrent &&
              stateRef.current.kind === "ready"
            ) {
              setSwitchError({ version: targetVersion, gone: true });
            } else {
              stateRef.current = { kind: "gone" };
              setState({ kind: "gone" });
            }
            return;
          }
          const sorted = sortedVersions(doc);
          const latest = latestVersionOf(doc);
          const shown = targetVersion ?? doc.version;
          const pinned =
            targetVersion !== undefined && targetVersion < latest ? targetVersion : undefined;
          latestRef.current = latest;
          pinnedRef.current = pinned;
          stateRef.current = { kind: "ready", doc };
          setVersions(sorted);
          setLatestVersion(latest);
          setPinnedVersion(pinned);
          setNewerVersion(undefined);
          setSwitchError(undefined);
          setState({ kind: "ready", doc });
          if (opts.announce) setStatus(`Showing Version ${shown}.`);
          // A newer version arrived in chat while the initial read was in flight: catch up now.
          if (pendingVersionRef.current > latest) refreshLatest();
        },
        (error) => {
          if (!liveRef.current || mine !== loadSeq.current) return;
          setSwitchingTo(undefined);
          if (opts.keepCurrent && stateRef.current.kind === "ready") {
            setSwitchError({ version: targetVersion, gone: false });
          } else {
            const next = error instanceof NotAvailable ? "not-available" : "unreachable";
            stateRef.current = { kind: next };
            setState({ kind: next });
          }
        },
      );
    },
    [id, refreshLatest],
  );

  // Explicit open or re-open of this document: load latest and move focus to the document heading.
  // biome-ignore lint/correctness/useExhaustiveDependencies: openSeq explicitly signals a new Open press.
  useEffect(() => {
    pinnedRef.current = undefined;
    setPinnedVersion(undefined);
    setNewerVersion(undefined);
    loadDoc(undefined);
    titleRef.current?.focus();
  }, [loadDoc, openSeq]);

  useEffect(() => {
    const stop = onDocumentsChange((change) => {
      if (change.id !== id) return;
      if (change.version > pendingVersionRef.current) pendingVersionRef.current = change.version;
      if (stateRef.current.kind === "ready" && change.version > latestRef.current) refreshLatest();
    });
    addEventListener("focus", refreshLatest);
    const tick = setInterval(refreshLatest, 60_000);
    return () => {
      stop();
      removeEventListener("focus", refreshLatest);
      clearInterval(tick);
    };
  }, [id, refreshLatest]);

  useAgain(state.kind === "unreachable", () => loadDoc(pinnedVersion));

  const readyDoc = state.kind === "ready" ? state.doc : undefined;
  const shownVersion = readyDoc ? (pinnedVersion ?? readyDoc.version) : undefined;
  const shownTitle = readyDoc?.title ?? initialTitle ?? "Document";

  const copy = async () => {
    if (!readyDoc) return;
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(readyDoc.body);
      if (!liveRef.current) return;
      setCopied(true);
      setStatus("Copied to clipboard.");
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        if (liveRef.current) setCopied(false);
      }, 2000);
    } catch {
      if (liveRef.current) setCopyError(true);
    }
  };

  const download = () => {
    if (!readyDoc) return;
    downloadDocument(readyDoc.title, readyDoc.body);
  };

  const viewLatest = () => {
    loadDoc(undefined, { keepCurrent: true, announce: true });
  };

  const versionItems = useMemo(
    () =>
      versions.map((v) => ({
        id: String(v.n),
        name: `Version ${v.n}`,
        more: formatWhen(v.at, timeZone) || undefined,
        picked: v.n === shownVersion,
        onPick: () => {
          if (v.n === shownVersion) return;
          if (v.n === latestVersion) {
            loadDoc(undefined, { keepCurrent: true, announce: true });
          } else {
            loadDoc(v.n, { keepCurrent: true, announce: true });
          }
        },
      })),
    [versions, shownVersion, latestVersion, timeZone, loadDoc],
  );

  const versionLabel =
    shownVersion !== undefined
      ? shownVersion < latestVersion
        ? `Version ${shownVersion} of ${latestVersion}. Switch version`
        : `Version ${shownVersion}. Switch version`
      : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    // Let open popups/menus handle Escape without closing the panel.
    if (document.querySelector(".popup, .dim")) return;
    event.preventDefault();
    onClose();
  };

  return (
    <article
      className="doc-panel"
      aria-labelledby={titleId}
      aria-busy={state.kind === "loading" || switchingTo !== undefined || undefined}
      onKeyDown={onKeyDown}
    >
      <div className="doc-bar">
        <IconButton label="All documents" icon="back" onClick={onBack} />
        <div className="doc-bar-actions">
          {readyDoc && shownVersion !== undefined && versionLabel && (
            <Menu
              label="Document versions"
              width={216}
              trigger={
                <Button small aria-label={versionLabel} waiting={switchingTo !== undefined}>
                  {`Version ${shownVersion}`}
                  <Icon name="chevron" size={12} />
                </Button>
              }
              items={versionItems}
            />
          )}
          {readyDoc && (
            <>
              <Button small onClick={() => void copy()}>
                {copied ? "Copied" : "Copy"}
              </Button>
              <Button small title="Download as Markdown" onClick={download}>
                Download
              </Button>
            </>
          )}
          <IconButton label="Close" icon="close" onClick={onClose} />
        </div>
      </div>

      <p className="sr-only" role="status">
        {status}
      </p>

      <div className="doc-scroll">
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className="doc-heading">
          {shownTitle}
        </h2>

        {copyError && <Notice role="alert">Could not copy.</Notice>}

        {switchError &&
          (switchError.gone ? (
            <Notice role="alert" loud={{ label: "View latest", onPick: viewLatest }}>
              {`Version ${switchError.version} is no longer available.`}
            </Notice>
          ) : (
            <Notice
              role="alert"
              loud={{
                label: "Try again",
                onPick: () => loadDoc(switchError.version, { keepCurrent: true, announce: true }),
              }}
            >
              {switchError.version !== undefined
                ? `Could not load Version ${switchError.version}.`
                : "Could not load the latest version."}
            </Notice>
          ))}

        {readyDoc && newerVersion !== undefined && pinnedVersion !== undefined && (
          <Notice role="status" loud={{ label: "View latest", onPick: viewLatest }}>
            {`Version ${newerVersion} is available.`}
          </Notice>
        )}

        {readyDoc &&
          newerVersion === undefined &&
          pinnedVersion !== undefined &&
          pinnedVersion < latestVersion && (
            <Notice quiet={{ label: "View latest", onPick: viewLatest }}>
              {`Viewing Version ${pinnedVersion} of ${latestVersion}.`}
            </Notice>
          )}

        {state.kind === "loading" && <Loading />}
        {state.kind === "unreachable" && <Unreachable onRetry={() => loadDoc(pinnedVersion)} />}
        {state.kind === "not-available" && <Notice>Not available.</Notice>}
        {state.kind === "gone" && (
          <PanelCard title="Document not found" line="This document is no longer available.">
            <Button small onClick={onBack}>
              All documents
            </Button>
          </PanelCard>
        )}
        {readyDoc && (
          <div className="message-body doc-body">
            <AgentText text={readyDoc.body} />
          </div>
        )}
      </div>
    </article>
  );
}
