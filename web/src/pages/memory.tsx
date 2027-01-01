// Settings → Memory: what their agents remember about them, a card for each. One can be found, changed where
// it stands and forgotten, with a way back from that; and all of it can go. Not on the list of pages where the
// hub has no memory (404 not_configured → NotAvailable).
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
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
import { sayUndo } from "../parts/toast.tsx";
import { Question } from "../question.tsx";
import {
  Button,
  IconButton,
  inView,
  type Load,
  Loaded,
  NotAvailable,
  Notice,
  useAgain,
} from "../ui.tsx";
import { Block, Page, useMark } from "./settings/parts.tsx";

/** The hub's own limit. */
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

  useAgain(load.state === "unreachable", () => read(false));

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

type Update = (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => void;

export function MemoryTab(props: {
  load: Load<Memories>;
  retry: () => void;
  onUpdate: Update;
  timeZone?: string;
}) {
  const { load, onUpdate } = props;
  const { memories: all, more } = load.state === "ready" ? load.data : { memories: [] };
  const [typed, setTyped] = useState("");
  const isFound = ({ content }: MemoryItem) =>
    content.toLowerCase().includes(typed.trim().toLowerCase());
  const [asks, setAsks] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [failed, setFailed] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const head = () => page.current?.querySelector("h2");
  const find = useMark("Memory");
  const end = useMark("Forget everything");
  const dates = datesIn(props.timeZone);

  const bringBack = async ({ content }: MemoryItem) => {
    try {
      const saved = await saveMemory(content);
      onUpdate((items) => [saved, ...items.filter(({ id }) => id !== saved.id)]);
    } catch {
      // Said where the way back was, which they may take after they left Settings.
      sayUndo("Could not bring it back.", () => void bringBack({ content } as MemoryItem));
    }
  };
  const forgetAll = async () => {
    setFailed(false);
    setClearing(true);
    try {
      await clearMemories();
      thenFocus(() => onUpdate(() => []), head);
    } catch {
      setFailed(true);
      // Some of them may be gone all the same.
      listMemories().then(
        (left) => onUpdate(() => left.memories),
        () => undefined,
      );
    } finally {
      setClearing(false);
    }
  };

  return (
    <Page
      ref={page}
      drawing="memory"
      title="Memory"
      line={
        load.state !== "ready"
          ? "What your agents remember about you."
          : all.length
            ? `${more ? "More than " : ""}${all.length} ${all.length > 1 ? "things" : "thing"} your agents remember about you, and use in every chat.`
            : "Nothing yet. It saves what matters as you talk."
      }
      acts={
        all.length > 0 && (
          <div className="set-find" {...find}>
            <input
              className="field"
              type="search"
              aria-label="Find in memory"
              placeholder="Find"
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !typed) return;
                // Settings hears the next one, and leaves.
                event.preventDefault();
                setTyped("");
              }}
            />
          </div>
        )
      }
    >
      {load.state === "unreachable" ? (
        <Notice role="alert" loud={{ label: "Try again", onPick: props.retry }}>
          Cannot reach your memory.
        </Notice>
      ) : (
        <Loaded load={load} retry={props.retry}>
          {() =>
            all.length > 0 && (
              <Block
                label="Saved memories"
                bare
                foot={
                  failed ? (
                    <span className="error" role="alert" ref={inView}>
                      Could not forget everything. Try again.
                    </span>
                  ) : !all.some(isFound) ? (
                    "Nothing with that word."
                  ) : (
                    more && "There are more than these. Forget everything removes them all."
                  )
                }
                ends={
                  <div {...end}>
                    <Button
                      kind="danger-quiet"
                      size={32}
                      waiting={clearing}
                      onClick={() => setAsks(true)}
                    >
                      {clearing ? "Forgetting…" : "Forget everything…"}
                    </Button>
                  </div>
                }
              >
                <ul className="set-grid" aria-label="Saved memories">
                  {all.map((item) => (
                    <Memory
                      key={item.id}
                      item={item}
                      day={dates.longDay(Date.parse(item.createdAt))}
                      isFound={isFound(item)}
                      onUpdate={onUpdate}
                      onForgotten={() => sayUndo("Forgotten.", () => void bringBack(item))}
                      head={head}
                    />
                  ))}
                </ul>
              </Block>
            )
          }
        </Loaded>
      )}
      {asks && (
        <Question
          title="Forget everything?"
          line="This can’t be undone."
          no="Keep memories"
          yes="Forget everything"
          danger
          onNo={() => setAsks(false)}
          onYes={() => {
            setAsks(false);
            void forgetAll();
          }}
        />
      )}
    </Page>
  );
}

/** Does what takes something away, and gives the keyboard another place if its own went with that. */
function thenFocus(change: () => void, next: () => HTMLElement | null | undefined) {
  flushSync(change);
  if (document.activeElement === document.body) next()?.focus();
}

/** One of them. What is typed in it is its own, so a few can be open, and one that fails keeps its words. */
function Memory(props: {
  item: MemoryItem;
  day: string;
  /** Hidden where it is not: what is typed in it stays. */
  isFound: boolean;
  onUpdate: Update;
  onForgotten(): void;
  /** Where the keyboard goes when none is left. */
  head(): HTMLElement | null | undefined;
}) {
  const { item, onUpdate } = props;
  const { id, content } = item;
  const card = useRef<HTMLLIElement>(null);
  /** The words as they are typed; unset where they are only read. */
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const run = async (write: () => Promise<void>, wrong: string) => {
    if (busy) return;
    setFailed(undefined);
    setBusy(true);
    try {
      await write();
    } catch {
      setFailed(wrong);
    } finally {
      setBusy(false);
    }
  };
  const close = () =>
    thenFocus(
      () => {
        setDraft(undefined);
        setFailed(undefined);
      },
      () => card.current?.querySelector("button"),
    );
  const words = draft?.trim() ?? "";
  const save = () => {
    if (words === content) return close();
    void run(async () => {
      const saved = await updateMemory(id, words);
      onUpdate((items) => items.map((one) => (one.id === id ? saved : one)));
      close();
    }, "Could not save that change. Try again.");
  };
  const forget = () =>
    run(async () => {
      await deleteMemory(id);
      const others = [...(card.current?.parentElement?.children ?? [])] as HTMLElement[];
      const at = others.indexOf(card.current as HTMLElement);
      const next = [...others.slice(at + 1), ...others.slice(0, at).reverse()].find(
        ({ hidden }) => !hidden,
      );
      thenFocus(
        () => onUpdate((items) => items.filter((one) => one.id !== id)),
        () => next?.querySelector("button") ?? props.head(),
      );
      props.onForgotten();
    }, "Could not forget that. Try again.");
  const wrong = failed && (
    <span className="error" role="alert" ref={inView}>
      {failed}
    </span>
  );
  return (
    <li className="set-card set-memory" ref={card} hidden={!props.isFound}>
      {draft === undefined ? (
        <>
          <div className="set-memory-words">
            <p className="selectable">{content}</p>
            <time dateTime={item.createdAt}>{props.day}</time>
            {wrong}
          </div>
          <IconButton
            label={`Edit: ${content}`}
            title="Edit"
            icon="pen"
            iconSize={15}
            pen={1.9}
            aria-disabled={busy || undefined}
            onClick={() => !busy && setDraft(content)}
          />
          <IconButton
            label={`Forget: ${content}`}
            title="Forget"
            icon="close"
            iconSize={15}
            aria-disabled={busy || undefined}
            onClick={() => void forget()}
          />
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              // Settings stays: this one is for the words alone.
              event.preventDefault();
              close();
            } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && words) {
              event.preventDefault();
              save();
            }
          }}
        >
          <textarea
            className="field"
            aria-label="What they remember"
            rows={3}
            maxLength={MAX_MEMORY_LENGTH}
            spellCheck
            // biome-ignore lint/a11y/noAutofocus: they pressed the button that this takes the place of.
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="set-memory-ends">
            {wrong}
            <Button kind="quiet" size={32} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" kind="do" size={32} waiting={busy || !words}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}
