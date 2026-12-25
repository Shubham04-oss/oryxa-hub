// Settings → Memory (ORY-399): list, inline edit, delete with Undo, and Forget everything.
// Hidden from Settings when AgentCore Memory is unconfigured (404 not_configured → NotAvailable).
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  clearMemories,
  deleteMemory,
  listMemories,
  type MemoryItem,
  saveMemory,
  updateMemory,
} from "../data/memory.ts";
import { Question } from "../question.tsx";
import {
  Button,
  Empty,
  IconButton,
  inView,
  type Load,
  Loading,
  NotAvailable,
  Notice,
} from "../ui.tsx";

const MAX_MEMORY_LENGTH = 1000;

function formatSavedAt(iso: string, timeZone?: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: timeZone || undefined,
    }).format(ms);
  } catch {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(ms);
  }
}

/** Loads memories on mount and refreshes whenever the window regains focus. */
export function useMemories(): [
  Load<readonly MemoryItem[]>,
  () => void,
  (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => void,
] {
  const [load, setLoad] = useState<Load<readonly MemoryItem[]>>({ state: "loading" });
  const latest = useRef(0);

  const read = useCallback((showLoading: boolean) => {
    latest.current += 1;
    const mine = latest.current;
    if (showLoading) setLoad({ state: "loading" });
    listMemories().then(
      (items) => mine === latest.current && setLoad({ state: "ready", data: items }),
      (error) =>
        mine === latest.current &&
        setLoad({ state: error instanceof NotAvailable ? "not-available" : "unreachable" }),
    );
  }, []);

  useEffect(() => {
    read(true);
    const onFocus = () => read(false);
    addEventListener("focus", onFocus);
    return () => {
      latest.current += 1;
      removeEventListener("focus", onFocus);
    };
  }, [read]);

  const retry = useCallback(() => read(true), [read]);
  const update = useCallback(
    (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) =>
      setLoad((current) =>
        current.state === "ready" ? { state: "ready", data: change(current.data) } : current,
      ),
    [],
  );
  return [load, retry, update];
}

export function MemoryPage({ timeZone }: { timeZone?: string } = {}) {
  const [load, retry, update] = useMemories();
  return <MemoryTab load={load} retry={retry} onUpdate={update} timeZone={timeZone} />;
}

type PendingFocus =
  | { kind: "heading" }
  | { kind: "undo" }
  | { kind: "edit-input" }
  | { kind: "edit-button"; id: string };

export function MemoryTab(props: {
  load: Load<readonly MemoryItem[]>;
  retry: () => void;
  onUpdate: (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => void;
  timeZone?: string;
}) {
  const [editingId, setEditingId] = useState<string>();
  const [draft, setDraft] = useState("");
  const [savingId, setSavingId] = useState<string>();
  const [deletingId, setDeletingId] = useState<string>();
  const [deleted, setDeleted] = useState<MemoryItem>();
  const [undoing, setUndoing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [pendingFocus, setPendingFocus] = useState<PendingFocus>();

  const headingRef = useRef<HTMLHeadingElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());

  // Restore focus intentionally whenever an edit, delete, undo or clear unmounts a focused control.
  useEffect(() => {
    if (!pendingFocus) return;
    if (pendingFocus.kind === "edit-input") {
      editInputRef.current?.focus();
    } else if (pendingFocus.kind === "edit-button") {
      const button = editButtons.current.get(pendingFocus.id);
      if (button) button.focus();
      else headingRef.current?.focus();
    } else if (pendingFocus.kind === "undo") {
      if (undoRef.current) undoRef.current.focus();
      else headingRef.current?.focus();
    } else if (pendingFocus.kind === "heading") {
      headingRef.current?.focus();
    }
    setPendingFocus(undefined);
  }, [pendingFocus]);

  const startEdit = useCallback((item: MemoryItem) => {
    setFailed(undefined);
    setEditingId(item.id);
    setDraft(item.content);
    setPendingFocus({ kind: "edit-input" });
  }, []);

  const cancelEdit = useCallback((id: string) => {
    setFailed(undefined);
    setEditingId(undefined);
    setDraft("");
    setPendingFocus({ kind: "edit-button", id });
  }, []);

  const saveEdit = useCallback(
    async (item: MemoryItem) => {
      const next = draft.trim();
      if (!next || next.length > MAX_MEMORY_LENGTH || savingId) return;
      if (next === item.content) {
        cancelEdit(item.id);
        return;
      }
      setFailed(undefined);
      setSavingId(item.id);
      try {
        const updated = await updateMemory(item.id, next);
        props.onUpdate((items) => items.map((row) => (row.id === item.id ? updated : row)));
        setEditingId(undefined);
        setDraft("");
        setPendingFocus({ kind: "edit-button", id: item.id });
      } catch {
        setFailed("Could not save that change. Try again.");
      } finally {
        setSavingId(undefined);
      }
    },
    [draft, savingId, cancelEdit, props.onUpdate],
  );

  const removeOne = useCallback(
    async (item: MemoryItem) => {
      if (deletingId || clearing) return;
      setFailed(undefined);
      setDeletingId(item.id);
      try {
        await deleteMemory(item.id);
        if (editingId === item.id) {
          setEditingId(undefined);
          setDraft("");
        }
        props.onUpdate((items) => items.filter((row) => row.id !== item.id));
        setDeleted(item);
        setPendingFocus({ kind: "undo" });
      } catch {
        setFailed("Could not delete that memory. Try again.");
      } finally {
        setDeletingId(undefined);
      }
    },
    [deletingId, clearing, editingId, props.onUpdate],
  );

  const undoDelete = useCallback(async () => {
    if (!deleted || undoing) return;
    setFailed(undefined);
    setUndoing(true);
    try {
      const restored = await saveMemory(deleted.content);
      props.onUpdate((items) => [restored, ...items.filter((row) => row.id !== restored.id)]);
      setDeleted(undefined);
      setPendingFocus({ kind: "edit-button", id: restored.id });
      // Refresh in the background so ordering and timestamps stay exact.
      listMemories().then(
        (fresh) => props.onUpdate(() => fresh),
        () => undefined,
      );
    } catch {
      setFailed("Could not restore that memory. Try again.");
    } finally {
      setUndoing(false);
    }
  }, [deleted, undoing, props.onUpdate]);

  const dismissUndo = useCallback(() => {
    setDeleted(undefined);
    const firstId = props.load.state === "ready" ? props.load.data[0]?.id : undefined;
    setPendingFocus(firstId ? { kind: "edit-button", id: firstId } : { kind: "heading" });
  }, [props.load]);

  const forgetAll = useCallback(async () => {
    if (clearing) return;
    setFailed(undefined);
    setClearing(true);
    try {
      await clearMemories();
      setEditingId(undefined);
      setDraft("");
      setDeleted(undefined);
      props.onUpdate(() => []);
      setPendingFocus({ kind: "heading" });
    } catch {
      setFailed("Could not forget everything right now. Try again.");
    } finally {
      setClearing(false);
    }
  }, [clearing, props.onUpdate]);

  const onEditKeyDown = useCallback(
    (id: string, event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape") {
        // Keep Settings open; Escape here cancels only inline editing.
        event.preventDefault();
        event.stopPropagation();
        cancelEdit(id);
      }
    },
    [cancelEdit],
  );

  const setEditButtonRef = useCallback((id: string) => {
    return (el: HTMLButtonElement | null) => {
      if (el) editButtons.current.set(id, el);
      else editButtons.current.delete(id);
    };
  }, []);

  const { load } = props;

  return (
    <>
      <header>
        <h2 ref={headingRef} tabIndex={-1}>
          Memory
        </h2>
        <p className="settings-line">What your agent remembers about you.</p>
      </header>
      <div className="settings-scroll">
        {load.state === "loading" && <Loading />}
        {load.state === "unreachable" && (
          <Notice role="alert" loud={{ label: "Try again", onPick: props.retry }}>
            Can't reach your memory right now.
          </Notice>
        )}
        {load.state === "not-available" && <Notice>Not available.</Notice>}
        {load.state === "ready" && (
          <>
            {deleted && (
              <div className="memory-undo" role="status" aria-live="polite">
                <span className="memory-undo-says">Memory deleted.</span>
                <span className="settings-actions">
                  <Button
                    ref={undoRef}
                    small
                    kind="do"
                    waiting={undoing}
                    onClick={() => void undoDelete()}
                  >
                    {undoing ? "Restoring…" : "Undo"}
                  </Button>
                  <IconButton label="Dismiss" icon="close" onClick={dismissUndo} />
                </span>
              </div>
            )}

            {load.data.length === 0 ? (
              <Empty>Nothing yet. It saves what matters as you talk.</Empty>
            ) : (
              <>
                <ul className="settings-box memory-list" aria-label="Saved memories">
                  {load.data.map((item) => {
                    const editing = editingId === item.id;
                    const busy = savingId === item.id || deletingId === item.id || clearing;
                    const trimmed = draft.trim();
                    const saveDisabled = busy || !trimmed || trimmed.length > MAX_MEMORY_LENGTH;
                    const when = formatSavedAt(item.createdAt, props.timeZone);
                    return (
                      <li key={item.id} className="settings-row memory-row">
                        {editing ? (
                          <form
                            className="memory-edit"
                            onSubmit={(event: FormEvent) => {
                              event.preventDefault();
                              void saveEdit(item);
                            }}
                          >
                            <input
                              ref={editInputRef}
                              className="field"
                              aria-label="Edit memory text"
                              maxLength={MAX_MEMORY_LENGTH}
                              value={draft}
                              onChange={(event) => setDraft(event.target.value)}
                              onKeyDown={(event) => onEditKeyDown(item.id, event)}
                            />
                            <span className="settings-actions">
                              <Button small onClick={() => cancelEdit(item.id)}>
                                Cancel
                              </Button>
                              <Button type="submit" small kind="do" waiting={saveDisabled}>
                                {savingId === item.id ? "Saving…" : "Save"}
                              </Button>
                            </span>
                          </form>
                        ) : (
                          <>
                            <span className="settings-what">
                              <span className="memory-text">{item.content}</span>
                              {when && (
                                <time className="caption memory-date" dateTime={item.createdAt}>
                                  {when}
                                </time>
                              )}
                            </span>
                            <span className="settings-actions">
                              <IconButton
                                ref={setEditButtonRef(item.id)}
                                label="Edit memory"
                                icon="pencil"
                                disabled={busy}
                                onClick={() => startEdit(item)}
                              />
                              <IconButton
                                label="Delete memory"
                                icon="cross"
                                disabled={busy}
                                onClick={() => void removeOne(item)}
                              />
                            </span>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>

                <div className="memory-footer">
                  <Button
                    small
                    kind="danger-quiet"
                    waiting={clearing}
                    onClick={() => setConfirmingClear(true)}
                  >
                    {clearing ? "Forgetting…" : "Forget everything"}
                  </Button>
                </div>
              </>
            )}

            {failed && (
              <Notice role="alert" ref={inView}>
                {failed}
              </Notice>
            )}
          </>
        )}

        {confirmingClear && (
          <Question
            title="Forget everything?"
            line="This can't be undone."
            no="Keep memories"
            yes="Forget everything"
            danger
            onNo={() => setConfirmingClear(false)}
            onYes={() => {
              setConfirmingClear(false);
              void forgetAll();
            }}
          />
        )}
      </div>
    </>
  );
}
