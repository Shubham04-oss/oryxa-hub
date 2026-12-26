// Text that saves itself once the person stops, and never loses what they typed.
import { useEffect, useReducer, useRef } from "react";

/** How long without typing counts as having stopped. */
const PAUSE = 800;

export type Draft = {
  /** What the field shows: what the person typed, else what is saved. */
  text: string;
  /** The person has typed, or opened it to, and it is not saved yet. */
  held: boolean;
  failed: boolean;
  /** What the last save was refused with. */
  why?: unknown;
  /** What the others are about whose text did not save. */
  elsewhere: readonly string[];
  /** Holds `text`, and saves it after a pause. */
  type(text: string): void;
  /** Holds `text` until the person leaves the field; `undefined` lets go of what was typed. */
  hold(text: string | undefined): void;
  send(): void;
  /** For the field, so what is saved never takes its place under the person's hands. */
  field: { onFocus(): void; onBlur(): void };
};

type Slot = {
  saved: string;
  typed?: string;
  failed?: unknown;
  sending?: string;
  /** The keyboard is in its field. */
  here: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/**
 * `of` names what the text is about. Each has a draft of its own, so what was typed about one agent is
 * never shown as, or saved to, the next one that is picked.
 */
export function useDraft(of: string, saved: string, save: (text: string) => Promise<void>): Draft {
  // Not state: a timer, or a save that comes back later than the render it began in, reads it too.
  const slots = useRef(new Map<string, Slot>()).current;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const is: Slot = slots.get(of) ?? { saved, here: false };
  slots.set(of, is);
  is.saved = saved;
  useEffect(
    () => () => {
      for (const { timer } of slots.values()) clearTimeout(timer);
    },
    [slots],
  );

  const hold = (text: string | undefined) => {
    clearTimeout(is.timer);
    is.typed = text;
    if (text === undefined) is.failed = undefined;
    redraw();
  };
  const send = () => {
    clearTimeout(is.timer);
    const text = is.typed;
    if (text === undefined || text === is.sending) return;
    if (text === is.saved && is.sending === undefined) {
      if (!is.here) hold(undefined);
      return;
    }
    is.sending = text;
    const done = () => {
      // A later save may be on its way already.
      if (is.sending === text) is.sending = undefined;
    };
    save(text).then(
      () => {
        done();
        is.failed = undefined;
        if (!is.here && is.typed === text) is.typed = undefined;
        redraw();
      },
      (error) => {
        done();
        is.failed = error;
        redraw();
      },
    );
  };
  return {
    text: is.typed ?? saved,
    held: is.typed !== undefined,
    failed: is.failed !== undefined,
    why: is.failed,
    elsewhere: [...slots].flatMap(([other, { failed }]) =>
      other !== of && failed !== undefined ? [other] : [],
    ),
    type: (text) => {
      hold(text);
      is.timer = setTimeout(send, PAUSE);
    },
    hold,
    send,
    field: {
      onFocus: () => {
        is.here = true;
      },
      onBlur: () => {
        is.here = false;
        send();
      },
    },
  };
}
