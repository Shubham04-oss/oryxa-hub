// Who a page is about: all of them in a row, the picked one bright, and a sentence about that one whose
// words can be pressed. Agents and Teammates begin with it.
import { Fragment, type ReactElement, type ReactNode } from "react";
import { ContextMenu, type MenuItem, SearchMenu } from "./menu.tsx";
import { usePlan } from "./panel.tsx";

export type Who = {
  id: string;
  name: string;
  /** Their stamp or their face, 52 or so across. */
  picture: ReactNode;
  /** What can be done with them, by the right button. */
  items?: readonly MenuItem[];
};

/** What one takes with the gap after it, and the gap alone. */
const [STEP, GAP] = [68, 14];

function Face(props: Who & { bright: boolean; on?: boolean; onPick(): void }) {
  const { name, items } = props;
  const face = (
    <button
      type="button"
      className="who"
      aria-pressed={props.on}
      aria-label={name}
      data-bright={props.bright || undefined}
      onClick={props.onPick}
    >
      <span className="who-picture">{props.picture}</span>
      <span className="who-name cut">{name}</span>
    </button>
  );
  if (!items) return face;
  return <ContextMenu label={`More for ${name}`} width={160} trigger={face} items={items} />;
}

export function WhoRow(props: {
  all: readonly Who[];
  /** The one that the page is about. */
  picked: string | undefined;
  onPick(id: string): void;
  /** A place at the end, for one more. */
  add?: Omit<Who, "items"> & { onPick(): void };
  /** What stands for the rest where the row is too short for them: an empty place with their number. */
  rest(more: string): ReactElement;
}) {
  const { all, picked, add } = props;
  const room = usePlan()?.desk?.words.w ?? 660;
  const fit = Math.max(2, Math.floor((room + GAP) / STEP)) - (add ? 1 : 0);
  const has = all.length > fit;
  // The picked one is always in sight.
  const last = all.findIndex(({ id }) => id === picked);
  const shown = !has
    ? all
    : [...all.slice(0, fit - 2), all[Math.max(last, fit - 2)]].filter((one) => one !== undefined);
  const each = has ? STEP : (room + GAP) / (all.length + (add ? 1 : 0));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for a form's fields.
    <div
      role="group"
      aria-label="Who it is about"
      className="who-row"
      style={{ "--most": `${Math.min(110, Math.floor(each) - GAP)}px` } as object}
    >
      {shown.map((one) => (
        <Face
          key={one.id}
          {...one}
          on={one.id === picked}
          bright={one.id === picked}
          onPick={() => props.onPick(one.id)}
        />
      ))}
      {has && (
        <SearchMenu
          label="All of them"
          width={240}
          value={picked ?? ""}
          items={all.map(({ id, name }) => ({ id, name }))}
          onPick={props.onPick}
          align="start"
          trigger={
            <button type="button" className="who" aria-label={`All ${all.length}`} data-bright>
              <span className="who-picture">{props.rest(`+${all.length - shown.length}`)}</span>
              <span className="who-name">More</span>
            </button>
          }
        />
      )}
      {add && <Face {...add} bright onPick={add.onPick} />}
    </div>
  );
}

/** A piece of the sentence: the first thing it says is dark, and what follows is quieter. */
export type Word = {
  says: string;
  quiet?: boolean;
  /** It has a line under it, and does this. */
  onPick?: () => void;
  /** Whether what it shows is there, where it shows something. */
  open?: boolean;
  /** Stands before it: the stamp of whom it names. */
  before?: ReactNode;
};

/** Has the keyboard go to the words that can be pressed, once what it was on is gone. */
export const toWords = () => document.querySelector<HTMLElement>(".sentence > .said")?.focus();

export const Sentence = ({ words, id }: { words: readonly Word[]; id?: string }) => (
  <h1 className="sentence" id={id}>
    {words.map(({ says, quiet, onPick, open, before }, i) => {
      const what = { "data-quiet": quiet || undefined, children: says };
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: a word is nothing but its place in the sentence.
        <Fragment key={i}>
          {before}
          {/* A word joiner: the stamp stays with the name it stands for. */}
          {before && "\u2060"}
          {onPick ? (
            <button
              type="button"
              className="said"
              aria-expanded={open}
              onClick={onPick}
              {...what}
            />
          ) : (
            <span {...what} />
          )}
        </Fragment>
      );
    })}
  </h1>
);

const NUMBERS = "no one two three four five six seven eight nine ten eleven twelve".split(" ");
/** 5 as "five", in the middle of a sentence. */
export const inWords = (count: number) => NUMBERS[count] ?? String(count);

export const upper = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** A name as a sentence has it: one longer than a line would push the rest out of sight. */
export const short = (name: string) => (name.length > 28 ? `${name.slice(0, 26).trim()}…` : name);

/** What a person or an agent wrote, inside a sentence: on one line, not longer than one, and in quotes. */
export function quoted(words: string, most = 38): string {
  const line = words.replace(/\s+/g, " ").trim();
  if (line.length <= most) return `“${line.replace(/[.,;:]+$/, "")}”`;
  const cut = line.slice(0, most);
  // One long word has no place to break, so it is cut where it is.
  const whole = cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut;
  return `“${whole.replace(/[\s.,;:]+$/, "")}…”`;
}
