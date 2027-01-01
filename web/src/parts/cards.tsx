// Cards. What is asked, handed on or sent is a postcard: its edge is dashed until it has happened, then
// solid. The rest is a plain card with rows. Paper is what stands for a file, a reminder or a routine.
import type { ComponentProps, ReactNode } from "react";
import { Icon, type IconName } from "../ui.tsx";
import { Ring } from "./controls.tsx";
import { Drawing, type DrawingName } from "./drawing.tsx";
import { Stamp, type StampOf } from "./stamp.tsx";

const names = (...all: (string | false | undefined)[]) => all.filter(Boolean).join(" ");

/** The edge alone, around anything: dashed while it is `open`, solid once it is done. */
export function Post({
  open,
  raised,
  as: As = "article",
  className,
  ...rest
}: ComponentProps<"article"> & {
  open: boolean;
  /** Lit while it is open too, where it lies on other things. */
  raised?: boolean;
  as?: "article" | "section" | "div" | "li";
}) {
  return (
    <As
      {...(rest as object)}
      className={names("post", className)}
      data-open={open}
      data-raised={raised || undefined}
    />
  );
}

/** One line of post: whose it is, what it is, how it stands, and what can be done with it. */
export function PostRow(props: {
  open: boolean;
  title: string;
  line?: ReactNode;
  /** A ring turns before the line. */
  working?: boolean;
  /** Its stamp, a face or an icon. */
  stamp: ReactNode;
  /** As one of a pile: lower, and its words smaller. */
  slim?: boolean;
  /** At its end: buttons, a dot, a time. */
  children?: ReactNode;
  raised?: boolean;
  as?: ComponentProps<typeof Post>["as"];
  className?: string;
}) {
  return (
    <Post
      as={props.as}
      open={props.open}
      raised={props.raised}
      className={names("post-row", props.slim && "slim", props.className)}
      aria-label={typeof props.line === "string" ? `${props.title}: ${props.line}` : props.title}
    >
      <span className="post-stamp">{props.stamp}</span>
      <div className="post-words">
        <h3 aria-level={2} className="cut">
          {props.title}
        </h3>
        {props.line && (
          <p>
            {props.working && <Ring />}
            <span className="cut">{props.line}</span>
          </p>
        )}
      </div>
      {props.children}
    </Post>
  );
}

/** What is asked in one line, its buttons beside it, or under it where there is no room. */
export function AskRow(props: {
  /** Who asks, for a screen reader: "Atlas asks you". */
  label: string;
  title: string;
  line?: ReactNode;
  stamp?: ReactNode;
  /** The buttons, 36 high, the one that does it last. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Post as="section" open className={names("ask-row", props.className)} aria-label={props.label}>
      <div className="ask-row-says">
        {props.stamp}
        <div>
          <h3 aria-level={2}>{props.title}</h3>
          {props.line && <p>{props.line}</p>}
        </div>
      </div>
      {props.children && <div className="ask-row-acts">{props.children}</div>}
    </Post>
  );
}

/**
 * A whole postcard: who asks, what, and the buttons. With an `address` it has a second side, where the
 * stamp is and under it to whom it goes and by what.
 */
export function Postcard(props: {
  open: boolean;
  /** "Mila asks" */
  from: string;
  title: string;
  line?: ReactNode;
  stamp?: ReactNode;
  address?: readonly string[];
  /** The buttons. */
  children?: ReactNode;
  className?: string;
}) {
  const { address, stamp } = props;
  return (
    <Post
      open={props.open}
      raised
      className={names("postcard", address && "addressed", props.className)}
      aria-label={props.title}
    >
      <div className="postcard-says">
        <p className="postcard-from cut">{props.from}</p>
        <h3 aria-level={2}>{props.title}</h3>
        {props.line && <p className="postcard-line">{props.line}</p>}
        {props.children && <div className="postcard-acts">{props.children}</div>}
      </div>
      {address ? (
        <>
          <span className="postcard-fold" />
          <div className="postcard-address">
            {stamp}
            <ul>
              {address.map((line) => (
                <li key={line} className="cut">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : (
        stamp
      )}
    </Post>
  );
}

/** The other side of any card: glass, with our Comet cut into it and no words. */
export const Glass = () => (
  <span className="glass" aria-hidden="true">
    <span className="glass-comet" />
    <span className="glass-sheen" />
  </span>
);

/** A card with two sides. Face up it says something; face `down` it is glass, and nobody can press it. */
export function TwoSides(props: {
  down: boolean;
  children: ReactNode;
  /** How long before it turns, for one of a pile. */
  wait?: number;
  className?: string;
}) {
  return (
    <div
      className={names("two-sides", props.className)}
      data-down={props.down}
      style={{ "--wait": `${props.wait ?? 0}ms` } as object}
    >
      <div className="side-up" inert={props.down}>
        {props.children}
      </div>
      <div className="side-down">
        <Glass />
      </div>
    </div>
  );
}

/** A plain card, with its name above it. */
export function Card(props: {
  title?: string;
  /** At the end of the name's line. */
  beside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={names("card-part", props.className)} aria-label={props.title}>
      {(props.title || props.beside) && (
        <header className="card-head">
          {props.title && <h3 className="cut">{props.title}</h3>}
          {props.beside}
        </header>
      )}
      <div className="card">{props.children}</div>
    </section>
  );
}

/** A row of a card: what it is, a line about it, and at its end what says or changes it. */
export function CardRow(props: { name: string; line?: ReactNode; children?: ReactNode }) {
  return (
    <div className="card-row">
      <div className="card-row-says">
        <div className="card-row-name cut">{props.name}</div>
        {props.line && <div className="card-row-line">{props.line}</div>}
      </div>
      {props.children}
    </div>
  );
}

/** The top of a card that shows what came of something: a drawing's line, two lines, and how it stands. */
export function CardTop(props: {
  drawing: DrawingName;
  title: string;
  line?: string;
  children?: ReactNode;
}) {
  return (
    <header className="card-top">
      <span className="round-place">
        <Drawing name={props.drawing} size={18} plain />
      </span>
      <div className="card-top-says">
        <h3 className="cut">{props.title}</h3>
        {props.line && <p className="cut">{props.line}</p>}
      </div>
      {props.children}
    </header>
  );
}

/** How something stands, in a word: "Moved", "Did not work". */
export function Standing(props: { icon: IconName; children: ReactNode }) {
  const tick = props.icon === "check";
  return (
    <span className="standing" role="status">
      <Icon name={props.icon} size={tick ? 13 : 14} pen={tick ? 3 : 2.2} />
      {props.children}
    </span>
  );
}

/** A small note with a corner folded over: a reminder. */
export function FoldedNote({ drawing }: { drawing: DrawingName }) {
  return (
    <span className="note paper" aria-hidden="true">
      <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
        <path
          className="paper-sheet"
          d="M7 1H37A6 6 0 0 1 43 7V32L32 43H7A6 6 0 0 1 1 37V7A6 6 0 0 1 7 1Z"
        />
        <path className="paper-fold" d="M43 32H35.5A3.5 3.5 0 0 0 32 35.5V43Z" />
      </svg>
      <Drawing name={drawing} size={30} />
    </span>
  );
}

/** A small postcard, with whose it is in its corner: a routine. */
export function SmallPostcard({ drawing, agent }: { drawing: DrawingName; agent: StampOf }) {
  return (
    <span className="small-postcard paper" aria-hidden="true">
      <Drawing name={drawing} size={34} pen={1.55} />
      <span className="small-postcard-stamp">
        <Stamp agent={agent} size="xs" />
      </span>
    </span>
  );
}

const SHEET =
  "M14 1H84Q90 1 94 5L123 34Q127 38 127 44V146A13 13 0 0 1 114 159H14A13 13 0 0 1 1 146V14A13 13 0 0 1 14 1Z";

/** A file, as the sheet it is, with its name under it. A picture's drawing fills the sheet. */
export function FileSheet(props: {
  name: string;
  /** "1 page, 62 KB" */
  line?: string;
  drawing: DrawingName;
  picked?: boolean;
  onPick(): void;
}) {
  const picture = props.drawing === "photo";
  return (
    <button
      type="button"
      className="file-sheet"
      aria-pressed={props.picked ?? false}
      onClick={props.onPick}
    >
      <span className="file-sheet-paper paper">
        <svg width="128" height="160" viewBox="0 0 128 160" aria-hidden="true">
          <path className="paper-sheet" d={SHEET} />
          {!picture && (
            <path className="file-sheet-lines" d="M18 88H108M18 103H94M18 118H104M18 133H66" />
          )}
        </svg>
        <Drawing name={props.drawing} size={picture ? 96 : 52} pen={picture ? 1 : 1.5} />
      </span>
      {props.picked && (
        <svg
          className="file-sheet-edge"
          width="128"
          height="160"
          viewBox="0 0 128 160"
          aria-hidden="true"
        >
          <path d={SHEET} transform="translate(-5.1 -5.8) scale(1.08 1.073)" strokeWidth="2" />
        </svg>
      )}
      <span className="file-sheet-name cut">{props.name}</span>
      {props.line && <span className="file-sheet-line cut">{props.line}</span>}
    </button>
  );
}
