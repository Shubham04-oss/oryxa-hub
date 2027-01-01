// Whom and what the person names with an "@": another of their agents, or an app they can connect. The
// agent's stamp, or the app's own logo, has the place of the "@", in the message box as in what was sent, and a
// line is under the name. It is for the eye alone: the agent gets "@Juno", and knows the others by name.
import { Popover } from "@base-ui/react/popover";
import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AgentView, doesOf, useCrew } from "./agents.tsx";
import { APP_IDS, type AppId, appName } from "./data/connections.ts";
import { AppMark } from "./parts/app-mark.tsx";
import { Stamp } from "./parts/stamp.tsx";
import { useEdges } from "./room.ts";

/** One that can be named: an agent, which can be off, or an app. */
export type Named = { id: string; name: string; line: string; agent?: AgentView; app?: AppId };

const HOLDS: Record<AppId, string> = {
  ...{
    gmail: "Mail",
    googlecalendar: "Plans",
    slack: "Messages",
    notion: "Pages",
    linear: "Issues",
  },
};
const APPS_NAMED: readonly Named[] = APP_IDS.map((app) => ({
  ...{ id: app, name: appName(app), line: HOLDS[app], app },
}));

/** All that can be named to this agent: nobody names the one they write to. */
export function useNamed(to?: string): readonly Named[] {
  const all = useCrew();
  return useMemo(
    () => [
      ...(all ?? [])
        .filter(({ id }) => id !== to)
        .map((agent) => ({
          id: agent.id ?? agent.name,
          name: agent.name,
          line: doesOf(agent),
          agent,
        })),
      ...APPS_NAMED,
    ],
    [all, to],
  );
}

/** Stands after the "@" in the box, for a stamp is wider than that. It keeps the line from ending there. */
const ROOM = "\u00a0";
/** The words as they are sent, without the room that the box has made in them. */
export const asSent = (draft: string) => draft.replaceAll(`@${ROOM}`, "@");

// ponytail: names further on in a very long text are not looked for, as it is read again with every letter.
const FAR = 20_000;
const escaped = (name: string) => name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Where each is named in a text, with its "@" and by how much of it, and not in an address. */
export function namedIn(text: string, all: readonly Named[]) {
  if (!text.includes("@")) return [];
  // The longest first: "Mila Two" is not "Mila".
  const names = all.map(({ name }) => name.trim()).filter(Boolean);
  names.sort((a, b) => b.length - a.length);
  if (!names.length) return [];
  const word = "[\\p{L}\\p{M}\\p{N}_]";
  const any = new RegExp(
    `(?<!${word}|[@/.\\\\-])(@${ROOM}?)(${names.map(escaped).join("|")})(?!${word}|[@/\\\\]|[.-]${word})`,
    "giu",
  );
  return [...text.slice(0, FAR).matchAll(any)].flatMap(({ 0: said, 1: sign, 2: name, index }) => {
    const of = all.find((one) => one.name.trim().toLowerCase() === name.toLowerCase());
    return of ? [{ at: index, end: index + said.length, sign, name, of }] : [];
  });
}

const MarkOf = ({ of: { agent, app } }: { of: Named }) =>
  agent ? (
    <Stamp agent={agent} size="xs" state={agent.off ? "Off" : "Idle"} className="cited-stamp" />
  ) : (
    app && <AppMark app={app} />
  );

/** The words in parts: what is named, and what is between. */
function inParts<T>(
  text: string,
  found: ReturnType<typeof namedIn>,
  part: (one: (typeof found)[number]) => T,
): (string | T)[] {
  let from = 0;
  const parts = found.flatMap((one) => {
    const before = text.slice(from, one.at);
    from = one.end;
    return [before, part(one)];
  });
  return [...parts, text.slice(from)];
}

/** What was sent, with the mark of each for its "@". `to` is the agent they were for. */
export function CitedWords({ text, to }: { text: string; to?: string }) {
  const all = useNamed(to);
  const found = useMemo(() => namedIn(text, all), [text, all]);
  return inParts(text, found, ({ at, sign, name, of }) => (
    <span key={at} className="cited">
      {/* To be read out and copied, not seen. */}
      <span className="cited-sign">{sign}</span>
      <MarkOf of={of} />
      <span className="cited-name">{name}</span>
    </span>
  ));
}

/**
 * The words of the box as they are seen while somebody is named in them. Those of the box itself stay in the same
 * places, unseen: it has the caret, what is picked and what is spelled wrong, and a field can't hold a picture.
 */
export function CitedOver(props: {
  box: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  all: readonly Named[];
}) {
  const { box, draft, all } = props;
  const found = useMemo(() => namedIn(draft, all), [draft, all]);
  const over = useRef<HTMLDivElement>(null);
  const isOn = found.length > 0;
  useLayoutEffect(() => {
    const [field, el] = [box.current, over.current];
    if (!isOn || !field || !el) return;
    const lay = () => {
      const { padding, maskImage } = getComputedStyle(field);
      const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = field;
      for (const [key, px] of Object.entries({ left, top, width, height }))
        el.style[key as "left"] = `${px}px`;
      el.style.padding = padding;
      el.style.maskImage = maskImage;
      el.scrollTop = field.scrollTop;
    };
    lay();
    field.toggleAttribute("data-over", true);
    const watch = new ResizeObserver(lay);
    for (const one of [field, field.form]) if (one) watch.observe(one);
    field.addEventListener("scroll", lay, { passive: true });
    return () => {
      field.removeAttribute("data-over");
      watch.disconnect();
      field.removeEventListener("scroll", lay);
    };
  });
  if (!isOn) return null;
  return (
    <div ref={over} className="cited-over" dir="auto" aria-hidden="true">
      {inParts(draft, found, ({ at, sign, name, of }) => (
        <Fragment key={at}>
          <span className="cited-at">
            <span className="cited-sign">{sign}</span>
            <MarkOf of={of} />
          </span>
          <span className="cited-name">{name}</span>
        </Fragment>
      ))}
      {/* The box has a line after its last break, and so has this. */}
      {"\u200b"}
    </div>
  );
}

// ---- The list that "@" opens

/** After an "@" that begins a word, up to the caret. A name can have a space in it. */
const ASKS = /(?:^|[\s(])@([^@\n]{0,40})$/;

/** What ends a name that was typed to its end: it is taken then, as by Enter. */
const ENDS = /^[\s,.;:!?)’']$/;

/**
 * The list over the box while a name is being written after "@": its keys, to be asked before the box's own,
 * and what it draws. `look` is told of each move of the caret. What is named is one piece for the caret too.
 */
export function useCiteList(box: RefObject<HTMLTextAreaElement | null>, all: readonly Named[]) {
  const id = useId();
  const [asks, setAsks] = useState<{ from: number; text: string }>();
  // Escape puts it away for this "@" alone.
  const [shut, setShut] = useState<number>();
  const [on, setOn] = useState(0);
  const edges = useEdges(5);
  const list = useRef<HTMLDivElement>(null);
  const was = useRef(0);
  const text = asks?.text.toLowerCase() ?? "";
  const found =
    asks && asks.from !== shut
      ? all.filter(({ name }) =>
          [name, ...name.split(/\s+/).slice(1)].some((n) => n.toLowerCase().startsWith(text)),
        )
      : [];
  const isOpen = found.length > 0;
  const at = Math.min(on, found.length - 1);
  useLayoutEffect(() => {
    if (isOpen) list.current?.children[at]?.scrollIntoView?.({ block: "nearest" });
  }, [isOpen, at]);

  const look = () => {
    const el = box.current;
    if (!el) return;
    const caret = el.selectionStart === el.selectionEnd ? el.selectionStart : 0;
    // Under a stamp nobody sees it: it goes on to the side that it was on its way to.
    if (caret && el.value.startsWith(`@${ROOM}`, caret - 1)) {
      const to = was.current < caret ? caret + 1 : caret - 1;
      was.current = to;
      return el.setSelectionRange(to, to);
    }
    was.current = caret;
    const now = ASKS.exec(el.value.slice(Math.max(0, caret - 42), caret));
    if (!now) return asks && setAsks(undefined);
    const from = caret - now[1].length - 1;
    if (asks?.from === from && asks.text === now[1]) return;
    if (asks?.from !== from) setShut(undefined);
    setAsks({ from, text: now[1] });
    setOn(0);
  };
  /** As if it was typed, so that ⌘Z takes it back. There is no other way to say that to a browser. */
  const put = (words: string, from: number, end: number) => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(from, end);
    document.execCommand(words ? "insertText" : "delete", false, words);
  };
  const pick = ({ name }: Named, then = " ") => {
    if (!asks) return;
    const end = asks.from + 1 + asks.text.length;
    const isThere = then === " " && box.current?.value[end] === " ";
    put(`@${ROOM}${name}${then}`, asks.from, end + (isThere ? 1 : 0));
    setAsks(undefined);
  };
  /** A whole name, or the stamp alone from before the first letter, goes at once. */
  const takeOut = (key: string) => {
    const el = box.current;
    if (!el || el.selectionStart !== el.selectionEnd) return false;
    const caret = el.selectionStart;
    for (const { at, end, sign } of namedIn(el.value, all)) {
      const [back, next] = [key === "Backspace", at + sign.length];
      if (caret === (back ? end : at)) put("", at, end);
      else if (back && caret === next) put("", at, next);
      else continue;
      return true;
    }
    return false;
  };
  /** Whether it is done with that. */
  const key = (event: KeyboardEvent): boolean => {
    const { key, altKey, ctrlKey, metaKey, shiftKey, nativeEvent } = event;
    if (nativeEvent.isComposing || altKey || ctrlKey || metaKey) return false;
    if ((key === "Backspace" || key === "Delete") && takeOut(key)) {
      event.preventDefault();
      return true;
    }
    if (!isOpen) return false;
    const whole = ENDS.test(key) && found.find(({ name }) => name.toLowerCase() === text);
    const step = { ArrowDown: 1, ArrowUp: -1 }[key];
    if (whole) {
      pick(whole, "");
      // What ended it comes after it, as it always does.
      return false;
    }
    if (step) setOn((at + step + found.length) % found.length);
    else if ((key === "Enter" || key === "Tab") && !shiftKey) pick(found[at]);
    else if (key === "Escape") setShut(asks?.from);
    else return false;
    event.preventDefault();
    return true;
  };
  return {
    look,
    key,
    /** For the field, which keeps the keyboard. */
    field: {
      "aria-autocomplete": "list" as const,
      "aria-controls": isOpen ? id : undefined,
      "aria-activedescendant": isOpen ? `${id} ${at}` : undefined,
      onSelect: look,
      onBlur: () => setAsks(undefined),
    },
    list: (
      <Popover.Root
        open={isOpen}
        onOpenChange={(_, { reason }) => reason === "escape-key" && setShut(asks?.from)}
      >
        <Popover.Portal>
          <Popover.Positioner
            className="popup"
            side="top"
            align="start"
            anchor={() => box.current?.closest(".composer") ?? null}
            sideOffset={14}
            collisionPadding={edges}
          >
            <Popover.Popup
              className="menu cite-list"
              ref={list}
              id={id}
              role="listbox"
              aria-label="Agents and apps"
              initialFocus={false}
              finalFocus={false}
              // The keyboard stays in the box.
              onMouseDown={(event) => event.preventDefault()}
            >
              {found.map((one, n) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the field has its keys.
                <div
                  key={one.id}
                  id={`${id} ${n}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={n === at}
                  className="menu-row"
                  data-highlighted={n === at ? "" : undefined}
                  onMouseMove={() => setOn(n)}
                  onClick={() => pick(one)}
                >
                  <MarkOf of={one} />
                  <span className="menu-name">
                    {one.name}
                    {one.line && <span className="menu-line cut">{one.line}</span>}
                  </span>
                </div>
              ))}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    ),
  };
}
