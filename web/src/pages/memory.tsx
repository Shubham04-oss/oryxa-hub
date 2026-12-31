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
  type Memories,
  type MemoryItem,
  saveMemory,
  updateMemory,
} from "../data/memory.ts";
import { datesIn } from "../data/settings.ts";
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

/** Loads memories on mount and refreshes whenever the window regains focus. */
export function useMemories(): [
  Load<Memories>,
  () => void,
  (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => void,
] {
  const [load, setLoad] = useState<Load<Memories>>({ state: "loading" });
  const latest = useRef(0);
  /** The read that "Loading" waits for: dropped, it would wait for good. */
  const waited = useRef(0);

  const read = useCallback((showLoading: boolean) => {
    latest.current += 1;
    const mine = latest.current;
    if (showLoading) {
      waited.current = mine;
      setLoad({ state: "loading" });
    }
    listMemories().then(
      (data) => mine === latest.current && setLoad({ state: "ready", data }),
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
  const update = useCallback((change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => {
    // A list asked for before this change does not know of it.
    if (waited.current !== latest.current) latest.current += 1;
    setLoad((current) =>
      current.state === "ready"
        ? {
            state: "ready",
            data: { ...current.data, memories: change(current.data.memories) },
          }
        : current,
    );
  }, []);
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

type UndoEntry = { key: number; item: MemoryItem };

export function MemoryTab(props: {
  load: Load<Memories>;
  retry: () => void;
  onUpdate: (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => void;
  timeZone?: string;
}) {
  const dates = datesIn(props.timeZone);
  const [editingId, setEditingId] = useState<string>();
  const [draft, setDraft] = useState("");
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [undoStack, setUndoStack] = useState<readonly UndoEntry[]>([]);
  const [undoingKeys, setUndoingKeys] = useState<ReadonlySet<number>>(() => new Set());
  const [clearing, setClearing] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [pendingFocus, setPendingFocus] = useState<PendingFocus>();

  const headingRef = useRef<HTMLHeadingElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const editInputRef = useRef<HTMLTextAreaElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const editingIdRef = useRef<string | undefined>(undefined);
  const savingIdsRef = useRef(new Set<string>());
  const deletingIdsRef = useRef(new Set<string>());
  const undoingKeysRef = useRef(new Set<number>());
  const undoStackRef = useRef<readonly UndoEntry[]>([]);
  const undoSeq = useRef(0);
  const mutationEpoch = useRef(0);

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
    editingIdRef.current = item.id;
    setEditingId(item.id);
    setDraft(item.content);
    setPendingFocus({ kind: "edit-input" });
  }, []);

  const cancelEdit = useCallback((id: string) => {
    setFailed(undefined);
    if (editingIdRef.current === id) {
      editingIdRef.current = undefined;
      setEditingId(undefined);
      setDraft("");
    }
    setPendingFocus({ kind: "edit-button", id });
  }, []);

  const saveEdit = useCallback(
    async (item: MemoryItem) => {
      const next = draft.trim();
      if (!next || next.length > MAX_MEMORY_LENGTH || savingIdsRef.current.has(item.id)) return;
      if (next === item.content) {
        cancelEdit(item.id);
        return;
      }
      setFailed(undefined);
      savingIdsRef.current.add(item.id);
      setSavingIds(new Set(savingIdsRef.current));
      mutationEpoch.current += 1;
      try {
        const updated = await updateMemory(item.id, next);
        props.onUpdate((items) => items.map((row) => (row.id === item.id ? updated : row)));
        // Only clear editing state if the person has not started editing another memory meanwhile.
        if (editingIdRef.current === item.id) {
          editingIdRef.current = undefined;
          setEditingId(undefined);
          setDraft("");
          setPendingFocus({ kind: "edit-button", id: item.id });
        }
      } catch {
        setFailed("Could not save that change. Try again.");
      } finally {
        savingIdsRef.current.delete(item.id);
        setSavingIds(new Set(savingIdsRef.current));
      }
    },
    [draft, cancelEdit, props.onUpdate],
  );

  const removeOne = useCallback(
    async (item: MemoryItem) => {
      if (deletingIdsRef.current.has(item.id) || clearing) return;
      setFailed(undefined);
      deletingIdsRef.current.add(item.id);
      setDeletingIds(new Set(deletingIdsRef.current));
      mutationEpoch.current += 1;
      try {
        await deleteMemory(item.id);
        if (editingIdRef.current === item.id) {
          editingIdRef.current = undefined;
          setEditingId(undefined);
          setDraft("");
        }
        props.onUpdate((items) => items.filter((row) => row.id !== item.id));
        const entry: UndoEntry = { key: ++undoSeq.current, item };
        undoStackRef.current = [...undoStackRef.current, entry];
        setUndoStack(undoStackRef.current);
        setPendingFocus({ kind: "undo" });
      } catch {
        setFailed("Could not delete that memory. Try again.");
      } finally {
        deletingIdsRef.current.delete(item.id);
        setDeletingIds(new Set(deletingIdsRef.current));
      }
    },
    [clearing, props.onUpdate],
  );

  const undoDelete = useCallback(
    async (target: UndoEntry) => {
      if (undoingKeysRef.current.has(target.key)) return;
      setFailed(undefined);
      undoingKeysRef.current.add(target.key);
      setUndoingKeys(new Set(undoingKeysRef.current));
      const myEpoch = ++mutationEpoch.current;
      try {
        const restored = await saveMemory(target.item.content);
        props.onUpdate((items) => [restored, ...items.filter((row) => row.id !== restored.id)]);
        undoStackRef.current = undoStackRef.current.filter((entry) => entry.key !== target.key);
        setUndoStack(undoStackRef.current);
        if (undoStackRef.current.length === 0) {
          setPendingFocus({ kind: "edit-button", id: restored.id });
        }
        // Refresh in the background only if no newer mutation happened while this restore was in flight.
        listMemories().then(
          (fresh) => {
            if (mutationEpoch.current === myEpoch) props.onUpdate(() => fresh.memories);
          },
          () => undefined,
        );
      } catch {
        setFailed("Could not restore that memory. Try again.");
      } finally {
        undoingKeysRef.current.delete(target.key);
        setUndoingKeys(new Set(undoingKeysRef.current));
      }
    },
    [props.onUpdate],
  );

  const dismissUndo = useCallback(
    (key: number) => {
      undoStackRef.current = undoStackRef.current.filter((entry) => entry.key !== key);
      setUndoStack(undoStackRef.current);
      if (undoStackRef.current.length === 0) {
        const firstId = props.load.state === "ready" ? props.load.data.memories[0]?.id : undefined;
        setPendingFocus(firstId ? { kind: "edit-button", id: firstId } : { kind: "heading" });
      } else {
        setPendingFocus({ kind: "undo" });
      }
    },
    [props.load],
  );

  const forgetAll = useCallback(async () => {
    if (clearing) return;
    setFailed(undefined);
    setClearing(true);
    mutationEpoch.current += 1;
    try {
      await clearMemories();
      editingIdRef.current = undefined;
      setEditingId(undefined);
      setDraft("");
      undoStackRef.current = [];
      setUndoStack([]);
      props.onUpdate(() => []);
      setPendingFocus({ kind: "heading" });
    } catch {
      setFailed("Could not forget everything. Try again.");
      // Some of them may be gone all the same.
      listMemories().then(
        (left) => props.onUpdate(() => left.memories),
        () => undefined,
      );
    } finally {
      setClearing(false);
    }
  }, [clearing, props.onUpdate]);

  const onEditKeyDown = useCallback(
    (item: MemoryItem, event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Escape") {
        // Keep Settings open; Escape here cancels only inline editing.
        event.preventDefault();
        event.stopPropagation();
        cancelEdit(item.id);
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void saveEdit(item);
      }
    },
    [cancelEdit, saveEdit],
  );

  const setEditButtonRef = useCallback((id: string) => {
    return (el: HTMLButtonElement | null) => {
      if (el) editButtons.current.set(id, el);
      else editButtons.current.delete(id);
    };
  }, []);

  // Show the newest undoable deletion that is not already restoring; fall back to a restoring
  // entry so "Restoring…" stays visible while its POST is in flight.
  const activeUndo =
    [...undoStack].reverse().find((entry) => !undoingKeys.has(entry.key)) ??
    undoStack[undoStack.length - 1];
  const activeUndoing = activeUndo ? undoingKeys.has(activeUndo.key) : false;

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
            Cannot reach your memory.
          </Notice>
        )}
        {load.state === "not-available" && <Notice>Not available.</Notice>}
        {load.state === "ready" && (
          <>
            {activeUndo && (
              <div className="memory-undo" role="status" aria-live="polite">
                <span className="memory-undo-says">Memory deleted.</span>
                <span className="settings-actions">
                  <Button
                    ref={undoRef}
                    small
                    kind="do"
                    waiting={activeUndoing}
                    onClick={() => void undoDelete(activeUndo)}
                  >
                    {activeUndoing ? "Restoring…" : "Undo"}
                  </Button>
                  <IconButton
                    label="Dismiss"
                    icon="close"
                    onClick={() => dismissUndo(activeUndo.key)}
                  />
                </span>
              </div>
            )}

            {load.data.memories.length === 0 ? (
              <Empty>Nothing yet. It saves what matters as you talk.</Empty>
            ) : (
              <>
                <ul className="memory-list" aria-label="Saved memories">
                  {load.data.memories.map((item) => {
                    const editing = editingId === item.id;
                    const saving = savingIds.has(item.id);
                    const deleting = deletingIds.has(item.id);
                    const busy = saving || deleting || clearing;
                    const trimmed = draft.trim();
                    const saveDisabled = busy || !trimmed || trimmed.length > MAX_MEMORY_LENGTH;
                    const when = dates.when(Date.parse(item.createdAt));
                    return (
                      <li key={item.id} className="settings-box memory-row">
                        {editing ? (
                          <form
                            className="memory-edit"
                            onSubmit={(event: FormEvent) => {
                              event.preventDefault();
                              void saveEdit(item);
                            }}
                          >
                            <textarea
                              spellCheck
                              ref={editInputRef}
                              className="field memory-textarea"
                              aria-label="Edit memory text"
                              rows={3}
                              maxLength={MAX_MEMORY_LENGTH}
                              value={draft}
                              onChange={(event) => setDraft(event.target.value)}
                              onKeyDown={(event) => onEditKeyDown(item, event)}
                            />
                            <span className="settings-actions">
                              <Button small onClick={() => cancelEdit(item.id)}>
                                Cancel
                              </Button>
                              <Button type="submit" small kind="do" waiting={saveDisabled}>
                                {saving ? "Saving…" : "Save"}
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

                {load.data.more && (
                  <Notice>There are more than these. Forget everything removes them all.</Notice>
                )}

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
            line="This can’t be undone."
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
