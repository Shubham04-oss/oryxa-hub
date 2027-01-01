// What every page of Settings is made of: its head, its blocks, and one line for each thing that is set.
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Drawing, type DrawingName } from "../../parts/drawing.tsx";
import { inView } from "../../ui.tsx";

/** What "Find a setting" went to, for a moment; another object each time, though it is the same one. */
export const Marked = createContext<{ name: string } | undefined>(undefined);

/** For what is found by this name: it comes into sight, is marked, and has the keyboard. */
export function useMark(name?: string) {
  const mark = useContext(Marked);
  const is = !!name && mark?.name === name;
  // As state, for what is on its way from the hub when it is found.
  const [place, ref] = useState<HTMLElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once more when it is found again.
  useEffect(() => {
    if (!is || !place) return;
    place.scrollIntoView({ block: "center" });
    // Of some to pick one of, the picked: having the keyboard picks the others.
    const control =
      ":is(button, input, a):not(:disabled, [role=slider], [role=radio], [type=radio])";
    place
      .querySelector<HTMLElement>(`${control}, [role=radio][aria-checked=true]`)
      ?.focus({ preventScroll: true });
  }, [is, mark, place]);
  return { ref, "data-marked": is || undefined };
}

/** A page: its drawing, its name and what it is for, then its blocks. */
export function Page(props: {
  drawing: DrawingName;
  title: string;
  line?: ReactNode;
  /** What changes all of the page, at the end of its head. */
  acts?: ReactNode;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div className="set-in" ref={props.ref}>
      <header className="set-head">
        <Drawing name={props.drawing} size={50} pen={1.35} />
        <div className="set-title">
          {/* It takes the keyboard's place where nothing else is left to. */}
          <h2 tabIndex={-1}>{props.title}</h2>
          <p>{props.line}</p>
        </div>
        {props.acts && <div className="set-head-acts">{props.acts}</div>}
      </header>
      <div className="set-blocks">{props.children}</div>
    </div>
  );
}

/** What belongs together, on one card unless it brings cards of its own (`bare`). */
export function Block(props: {
  head?: string;
  /** What it is called where it shows no head. */
  label?: string;
  /** Buttons at the end of its head. */
  acts?: ReactNode;
  /** A word about it, under its card. */
  foot?: ReactNode;
  /** Buttons for all that is on it, under that. */
  ends?: ReactNode;
  /** As a row's, where "Find a setting" knows it by another name than its head. */
  finds?: string;
  /** It shares the row with the next one, while there is room for both. */
  half?: boolean;
  bare?: boolean;
  children?: ReactNode;
}) {
  const mark = useMark(props.finds ?? props.head);
  return (
    <section
      className="set-block"
      aria-label={props.head ?? props.label}
      data-half={props.half || undefined}
    >
      {props.head && (
        <div className="set-block-head">
          <h3>{props.head}</h3>
          {props.acts}
        </div>
      )}
      {props.bare ? (
        props.children
      ) : (
        <div className="set-card" {...mark}>
          {props.children}
        </div>
      )}
      {props.foot && (
        <p className="set-foot" role="status">
          {props.foot}
        </p>
      )}
      {props.ends && <div className="set-ends">{props.ends}</div>}
    </section>
  );
}

/**
 * What was done or refused last, for the foot of the block it is about. Each is an element of its own, so it
 * is read out, comes into sight, and has the keyboard where the button that was pressed has gone.
 */
export function useSaid() {
  const [said, setSaid] = useState<{ n: number; words: ReactNode; isWrong: boolean }>();
  return {
    said: said && <Said key={said.n} {...said} />,
    /** Nothing takes away what was said before. */
    say: useCallback(
      (words?: ReactNode, isWrong = false) =>
        setSaid((last) => (words ? { n: (last?.n ?? 0) + 1, words, isWrong } : undefined)),
      [],
    ),
  };
}

export function Said({ words, isWrong }: { words: ReactNode; isWrong?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    inView(ref.current);
    if (document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <span
      className={isWrong ? "set-said error" : "set-said"}
      role={isWrong ? "alert" : undefined}
      tabIndex={-1}
      ref={ref}
    >
      {words}
    </span>
  );
}

/** One thing: its name, a word about it, and what changes it at its end. */
export function Row(props: {
  name: string;
  /** What "Find a setting" knows it by, where that is not its name; false where it does not. */
  finds?: string | false;
  line?: ReactNode;
  /** A stamp, a face or a logo before it. */
  lead?: ReactNode;
  /** What went wrong with it, or that it needs them. */
  wrong?: ReactNode;
  /** What changes it is wide, so in a narrow page it stands under the words. */
  wide?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className="set-row"
      data-wide={props.wide || undefined}
      {...useMark(props.finds === false ? undefined : (props.finds ?? props.name))}
    >
      {props.lead}
      <div className="set-what">
        <div className="set-name">{props.name}</div>
        {props.line && <div className="set-line">{props.line}</div>}
        {props.wrong}
      </div>
      {props.children && <div className="set-acts">{props.children}</div>}
    </div>
  );
}

/** What can only be read here, at the end of its row. */
export const Value = ({ children }: { children: ReactNode }) => (
  <span className="set-value">{children}</span>
);

/** What goes wrong in a row, said under its name. */
export const RowWrong = ({ children }: { children: ReactNode }) => (
  <span className="error" role="alert">
    {children}
  </span>
);

/** A field at the end of a row, whose name is the field's too. */
export const RowField = ({ label, ...rest }: ComponentProps<"input"> & { label: string }) => (
  <input className="field" type="text" aria-label={label} autoComplete="off" {...rest} />
);
