// The message box as it is drawn, on every page: whom it writes to, the files over the words, which grow
// with what is written and then scroll, who answers, and one button that sends or stops.
import {
  type ClipboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type AgentView, doesOf } from "./agents.tsx";
import { CitedOver, type Named, useCiteList } from "./cited.tsx";
import type { FilePart } from "./data/chats.ts";
import { Menu } from "./menu.tsx";
import { isOver } from "./over.ts";
import { usePlan } from "./panel.tsx";
import { bytesIn, FileChip } from "./parts/file.tsx";
import { Tip } from "./parts/tip.tsx";
import { linesIn } from "./room.ts";
import { backToWords, wholeBox } from "./seat.tsx";
import { type AgentState, Icon, IconButton, Mascot } from "./ui.tsx";

export { SeatPicker } from "./seat.tsx";

/** The most the cloud computer stores of one, as the hub has it (agent/lib/vm.ts). */
const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** What the files take over the words. */
const TRAY = 68;

const NOBODY: readonly Named[] = [];

/** One that can't go along, where it was among the files as it was picked. */
type Refused = { name: string; why: string; at: number };
/** One that is being read: it stands there already, as it will look, and nothing is sent without it. */
type Coming = {
  file: File;
  url: string;
  read: Promise<FilePart | Omit<Refused, "at"> | undefined>;
  /** Takes it out again, and then nothing comes of it. */
  stop(): void;
  isOut: boolean;
};

/** For the picture alone its look is enough. */
type To = Omit<Whom, "agent"> & {
  agent: Pick<AgentView, "name" | "character"> & Partial<AgentView>;
};
export type Whom = {
  agent: AgentView;
  state?: AgentState;
  /** They can be written to instead, from a menu under the picture: only until something is said. */
  others?: readonly AgentView[];
  onPick?(agent: AgentView): void;
  /** Shows who it is. Unset where the page does. */
  onLook?(): void;
};

/**
 * A press by the pointer leaves the keyboard in the message box, or brings it there, as a button in a Mac app
 * never takes it: in the box's pill, and on what belongs to it. A menu has its own, and gives it back itself.
 */
export const leavesKeys = (box: RefObject<HTMLTextAreaElement | null>) => (event: MouseEvent) => {
  const to = event.target as Node;
  if (to === box.current || !event.currentTarget.contains(to) || isOver()) return;
  event.preventDefault();
  box.current?.focus({ preventScroll: true });
};

export function Composer(props: {
  box: RefObject<HTMLTextAreaElement | null>;
  /** What it says while it is empty, and that in fewer words, for a box with no room for it. */
  hint: string;
  short?: string;
  /** Whose picture stands in it, where one does. */
  whom?: To;
  draft: string;
  onDraft(text: string): void;
  files: readonly FilePart[];
  /** Unset where only words can be sent. */
  onAttach?(files: FilePart[]): void;
  onRemove?(index: number): void;
  /** How many stand in the tray: the files, those that are being read, and those that can't go. */
  onTray?(count: number): void;
  onSend(): void;
  /** A turn is running that can be stopped. */
  canStop: boolean;
  onStop?(): void;
  /** How long that has worked. */
  time?: ReactNode;
  /** Who answers, where the person can pick (`SeatPicker`). */
  seat?: ReactNode;
  /** Who and what can be named in it (`useNamed`): "@" opens a list of them, whose mark takes its place. */
  named?: readonly Named[];
  /** Nothing can be sent now. */
  blocked: boolean;
  /** Not yet, as the one they picked can't answer or the chat catches up: they may write meanwhile. */
  waits?: boolean;
}) {
  const boxId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const { box, files, blocked } = props;
  const [refused, setRefused] = useState<readonly Refused[]>([]);
  // ponytail: in this drawing of the box alone. In a chat that is left meanwhile they stand there once they are
  // read, and a message sent within that second goes without them: with the draft, should files get larger.
  const [coming, setComing] = useState<readonly Coming[]>([]);
  const { named = NOBODY, draft } = props;
  const list = useCiteList(box, named);
  const tray = files.length + refused.length + coming.length;
  const hasFiles = tray > 0;
  const tellTray = useRef(props.onTray);
  tellTray.current = props.onTray;
  useLayoutEffect(() => tellTray.current?.(tray), [tray]);
  const lines = useLines(box, props.draft, hasFiles);
  const count = useRef(0);
  count.current = files.length;
  const attach = async (picked: readonly File[]) => {
    const all = picked.map(reading);
    setComing((now) => [...now, ...all]);
    const parts: FilePart[] = [];
    const not: Refused[] = [];
    for (const [n, one] of (await Promise.all(all.map(({ read }) => read))).entries()) {
      if (!one || all[n].isOut) continue;
      if ("why" in one) not.push({ ...one, at: count.current + parts.length });
      else parts.push(one);
    }
    setComing((now) => now.filter((one) => !all.includes(one)));
    setRefused((now) => [...now, ...not]);
    if (parts.length) props.onAttach?.(parts);
  };
  const { box: pill, kind } = usePlan() ?? {};
  // What the box's buttons take, and about that much for each letter in its own size.
  const isTight = !!pill && pill.w < 250 + (kind === "chat" ? 8 : 9) * props.hint.length;
  const canAttach = !!props.onAttach && !blocked;
  const over = useDropped(canAttach, (dropped) => {
    void attach(dropped);
    box.current?.focus();
  });
  const said = props.draft.trim() !== "" || files.length + coming.length > 0;
  const ready = said && !coming.length && !blocked && !props.waits;
  const stops = props.canStop && !said;
  const send = () => {
    if (!ready) return;
    setRefused([]);
    props.onSend();
    // From its button too: they write on.
    box.current?.focus();
  };
  const paste = (event: ClipboardEvent) => {
    const { files, types } = event.clipboardData;
    // Cells of a sheet come as words and as their picture: the words are meant.
    if (!canAttach || !files.length || types.includes("text/plain")) return;
    event.preventDefault();
    void attach([...files]);
  };
  const remove = (index: number) => {
    props.onRemove?.(index);
    setRefused((now) => now.map((one) => (one.at > index ? { ...one, at: one.at - 1 } : one)));
    // The button goes with its file, so the keyboard moves to the box.
    box.current?.focus();
  };
  const refusedAt = (index: number) =>
    refused.flatMap((one, n) =>
      one.at === index
        ? [
            <RefusedFile
              // biome-ignore lint/suspicious/noArrayIndexKey: the same one can be refused twice.
              key={`no ${n}`}
              {...one}
              onRemove={() => {
                setRefused((now) => now.filter((other) => other !== one));
                box.current?.focus();
              }}
            />,
          ]
        : [],
    );
  return (
    <div className="composer" data-drop={over !== undefined || undefined}>
      <form
        className="composer-line"
        aria-label="Message"
        onMouseDown={leavesKeys(box)}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {hasFiles && (
          <Tray>
            {files.flatMap((file, index) => [
              ...refusedAt(index),
              // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be attached twice.
              <Attached key={index} {...shownOf(file)} onRemove={() => remove(index)} />,
            ])}
            {refusedAt(files.length)}
            {coming.map((one) => (
              <Attached
                key={one.url}
                {...{ name: one.file.name, type: one.file.type, size: one.file.size, src: one.url }}
                isComing
                onRemove={() => {
                  one.stop();
                  setComing((now) => now.filter((other) => other !== one));
                  box.current?.focus();
                }}
              />
            ))}
          </Tray>
        )}
        {props.whom && <Picture {...props.whom} />}
        {props.onAttach && (
          <>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const picked = [...(event.target.files ?? [])];
                // Cleared, so the same file can be picked again after it was removed.
                event.target.value = "";
                void attach(picked);
              }}
            />
            <IconButton
              label="Attach a file"
              icon="plus"
              size={36}
              iconSize={18}
              kind="frost"
              disabled={blocked}
              onClick={() => picker.current?.click()}
            />
          </>
        )}
        <label htmlFor={boxId} className="sr-only">
          Message
        </label>
        <textarea
          spellCheck
          id={boxId}
          ref={box}
          rows={1}
          dir="auto"
          placeholder={(isTight && props.short) || props.hint}
          value={props.draft}
          disabled={blocked}
          style={{ maxHeight: lines }}
          {...list.field}
          onChange={(event) => {
            props.onDraft(event.target.value);
            list.look();
          }}
          onPaste={paste}
          onKeyDown={(event) => {
            if (list.key(event)) return;
            // As in any Mac app. With words in the box its button sends them, so this is the way.
            if (event.key === "." && event.metaKey && props.canStop) {
              event.preventDefault();
              return props.onStop?.();
            }
            // Enter that ends a word being composed (Japanese, Hindi) is not Send.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
        />
        {props.canStop && props.time && <span className="composer-time">{props.time}</span>}
        {props.seat}
        <Tip says={stops ? "Stop, ⌘." : "Send"}>
          <button
            // Two buttons in one place: a second press on Stop is never one on Send, and the box has the keyboard.
            key={stops ? "stop" : "send"}
            type={stops ? "button" : "submit"}
            className={stops ? "composer-button stop" : "composer-button send"}
            aria-label={stops ? "Stop" : "Send"}
            aria-disabled={stops ? undefined : !ready}
            data-waits={(said && !ready) || undefined}
            onClick={stops ? props.onStop : undefined}
          >
            <Icon name={stops ? "stop" : "send"} size={18} pen={2.3} />
            {props.canStop && (
              <svg className="ring composer-ring" viewBox="0 0 46 46" aria-hidden="true">
                <circle cx="23" cy="23" r="22" strokeWidth="2" strokeDasharray="36 200" />
              </svg>
            )}
          </button>
        </Tip>
        <CitedOver {...{ box, draft, all: named }} />
      </form>
      {list.list}
      {over !== undefined && (
        <div className="composer-drop" role="status">
          <p>{over === 1 ? "Drop it here" : "Drop them here"}</p>
          <p>
            {filesOf(over)}
            {props.whom && `, for ${props.whom.agent.name}`}
          </p>
        </div>
      )}
    </div>
  );
}

// ---- Whom it is for

/** Their picture, with a menu of the others where there is one, or else the way to who they are. */
function Picture(props: To) {
  const button = useRef<HTMLButtonElement>(null);
  const { agent, others = [], onPick } = props;
  const state = props.state ?? (agent.off ? "Off" : "Idle");
  const size = usePlan()?.kind === "chat" ? 46 : 54;
  const face = <Mascot character={agent.character} state={state} size={size} whole />;
  if (!onPick || others.length < 2) {
    if (!props.onLook) return <span className="composer-to">{face}</span>;
    return (
      <Tip says={agent.name}>
        <button
          type="button"
          className="composer-to"
          aria-label={agent.name}
          onClick={props.onLook}
        >
          {face}
        </button>
      </Tip>
    );
  }
  return (
    <Menu
      label="Which agent"
      side="top"
      align="start"
      width={264}
      anchor={() => wholeBox(button.current)}
      offset={14}
      back={() => backToWords(button.current)}
      trigger={
        <button type="button" ref={button} className="composer-to" aria-label={agent.name}>
          {face}
          <span className="composer-others">
            <Icon name="chevron" size={9} pen={3} />
          </span>
        </button>
      }
      items={others.map((one) => ({
        id: one.id ?? "",
        name: one.name,
        line: doesOf(one) || undefined,
        icon: <Mascot character={one.character} state={one.off ? "Off" : "Idle"} size={34} whole />,
        picked: one.id === agent.id,
        onPick: () => onPick(one),
      }))}
    />
  );
}

// ---- What goes along

/** The files, in a row that scrolls where they do not fit, and fades there. */
function Tray({ children }: { children: ReactNode }) {
  const row = useRef<HTMLUListElement>(null);
  const [goesOn, setGoesOn] = useState(false);
  const look = () => {
    const el = row.current;
    if (el) setGoesOn(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
  };
  useLayoutEffect(look);
  // One that can't go is not out of sight when it comes: it goes without a word as the message is sent.
  const seen = useRef(0);
  useLayoutEffect(() => {
    const all = row.current?.querySelectorAll(".file-refused") ?? [];
    if (all.length > seen.current)
      all[seen.current].scrollIntoView?.({ inline: "center", block: "nearest" });
    seen.current = all.length;
  });
  useEffect(() => {
    addEventListener("resize", look);
    return () => removeEventListener("resize", look);
  });
  return (
    <ul
      ref={row}
      className="composer-files"
      aria-label="Attached"
      data-goes-on={goesOn || undefined}
      onScroll={look}
    >
      {children}
    </ul>
  );
}

const shownOf = ({ filename: name, mediaType: type, data: src }: FilePart) => ({
  ...{ name, type, src, size: bytesIn(src) },
});
function Attached(props: {
  name: string;
  type: string;
  src: string;
  size: number;
  isComing?: true;
  onRemove(): void;
}) {
  const { name, type, src, size, isComing, onRemove } = props;
  // Not every picture is one that a page can show, such as a phone's own.
  const [isBroken, setIsBroken] = useState(false);
  const isShown = type.startsWith("image/") && !isBroken;
  return (
    <li data-photo={isShown || undefined} aria-busy={isComing}>
      {isShown ? (
        <img src={src} alt={name} onError={() => setIsBroken(true)} />
      ) : (
        <FileChip {...{ name, type, size }} />
      )}
      <Remove name={name} onRemove={onRemove} />
    </li>
  );
}

function RefusedFile({ name, why, onRemove }: Refused & { onRemove(): void }) {
  return (
    <li>
      <span className="file-refused" role="alert">
        <Icon name="alert" size={18} pen={2} />
        <span className="file-words">
          <span className="file-name cut">{name}</span>
          <span className="file-size cut">{why}</span>
        </span>
      </span>
      <Remove name={name} onRemove={onRemove} />
    </li>
  );
}

const Remove = ({ name, onRemove }: { name: string; onRemove(): void }) => (
  <IconButton
    label={`Remove ${name}`}
    title="Remove"
    icon="close"
    size={20}
    iconSize={10}
    pen={3}
    onClick={onRemove}
  />
);

function reading(file: File): Coming {
  const { name, size, type } = file;
  const reader = new FileReader();
  const url = URL.createObjectURL(file);
  const read: Coming["read"] = new Promise((resolve) => {
    if (size > MAX_FILE_BYTES) return resolve({ name, why: "Too large, 8 MB at most" });
    reader.onload = () =>
      resolve({
        type: "file",
        data: String(reader.result),
        mediaType: type || "application/octet-stream",
        filename: name,
      });
    // Most often a folder, which looks like a file until it is opened.
    reader.onerror = () => resolve({ name, why: "It can’t be read as a file" });
    // So that those which came with it need not wait for it.
    reader.onabort = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
  return {
    ...{ file, url, isOut: false },
    read: read.finally(() => URL.revokeObjectURL(url)),
    stop() {
      this.isOut = true;
      reader.abort();
    },
  };
}

const COUNTS = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const filesOf = (count: number) =>
  count ? `${COUNTS[count - 1] ?? count} ${count === 1 ? "file" : "files"}` : "Files";

/** How many files are held over the window, which takes them wherever they are let go. */
function useDropped(isOn: boolean, onDrop: (files: File[]) => void): number | undefined {
  const [over, setOver] = useState<number>();
  const drop = useRef(onDrop);
  drop.current = onDrop;
  useEffect(() => {
    if (!isOn) return;
    const on = new AbortController();
    const { signal } = on;
    const listen = (
      kind: "dragenter" | "dragover" | "dragleave" | "drop",
      act: (event: DragEvent) => void,
    ) =>
      addEventListener(
        kind,
        (event) => {
          // Under Settings, or a question, nobody would see where they went.
          if (event.dataTransfer?.types.includes("Files") && !isOver()) act(event);
        },
        { signal },
      );
    const held = (event: DragEvent) => {
      event.preventDefault();
      if (!event.dataTransfer) return;
      event.dataTransfer.dropEffect = "copy";
      setOver([...event.dataTransfer.items].filter(({ kind }) => kind === "file").length);
    };
    listen("dragenter", held);
    listen("dragover", held);
    // It says so between any two parts of the page too: only out of the window it goes to nothing.
    listen("dragleave", (event) => !event.relatedTarget && setOver(undefined));
    listen("drop", (event) => {
      event.preventDefault();
      setOver(undefined);
      drop.current([...(event.dataTransfer?.files ?? [])]);
    });
    return () => {
      on.abort();
      setOver(undefined);
    };
  }, [isOn]);
  return over;
}

// ---- How high it is

/**
 * Has the words stand over the buttons once they are more than one line, and fade where they scroll. It
 * asks the page itself, each time as if they were one line, so that it never goes back and forth. Gives
 * how high they are at most.
 */
function useLines(
  box: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  hasFiles: boolean,
): number {
  const { step, ...room } = usePlan()?.writes ?? { step: 22, least: 9, most: 9, room: 0 };
  const most = linesIn({ step, ...room }, hasFiles ? TRAY : 0) * step;
  useLayoutEffect(() => {
    const field = box.current;
    const form = field?.form;
    if (!field || !form) return;
    let wide = 0;
    const layOut = () => {
      form.removeAttribute("data-tall");
      field.removeAttribute("data-more");
      if (!draft) return;
      if (field.scrollHeight <= field.clientHeight + 2) return;
      form.setAttribute("data-tall", "");
      field.toggleAttribute("data-more", field.scrollHeight > most + 2);
      // The browser scrolls to the caret, which at the end is still in what fades.
      if (field.selectionEnd === draft.length) field.scrollTop = field.scrollHeight;
    };
    layOut();
    const watch = new ResizeObserver(() => {
      if (form.clientWidth === wide) return;
      wide = form.clientWidth;
      layOut();
    });
    watch.observe(form);
    return () => watch.disconnect();
  }, [box, draft, most]);
  return most;
}
