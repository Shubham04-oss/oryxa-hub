// Text that saves itself once the person stops, and never loses what they typed.
import { useEffect, useRef, useState } from "react";

/** How long without typing counts as having stopped. */
const PAUSE = 800;

export type Draft = {
  /** What the field shows: what the person typed, else what is saved. */
  text: string;
  /** The person has typed, or opened it to, and it is not saved yet. */
  held: boolean;
  failed: boolean;
  /** Holds `text`, and saves it after a pause. */
  type(text: string): void;
  /** Holds `text` until the person leaves the field; `undefined` lets go of what was typed. */
  hold(text: string | undefined): void;
  send(): void;
  /** For the field, so what is saved never takes its place under the person's hands. */
  field: { onFocus(): void; onBlur(): void };
};

export function useDraft(saved: string, save: (text: string) => Promise<void>): Draft {
  const [typed, setTyped] = useState<string>();
  const [failed, setFailed] = useState(false);
  // The same as above, for a timer or a save that comes back later than the render it began in.
  const now = useRef({ saved, typed, sending: undefined as string | undefined, here: false });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  now.current.saved = saved;
  useEffect(() => () => clearTimeout(timer.current), []);

  const hold = (text: string | undefined) => {
    clearTimeout(timer.current);
    now.current.typed = text;
    setTyped(text);
    if (text === undefined) setFailed(false);
  };
  const send = () => {
    clearTimeout(timer.current);
    const is = now.current;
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
        setFailed(false);
        if (!is.here && is.typed === text) hold(undefined);
      },
      () => {
        done();
        setFailed(true);
      },
    );
  };
  return {
    text: typed ?? saved,
    held: typed !== undefined,
    failed,
    type: (text) => {
      hold(text);
      timer.current = setTimeout(send, PAUSE);
    },
    hold,
    send,
    field: {
      onFocus: () => {
        now.current.here = true;
      },
      onBlur: () => {
        now.current.here = false;
        send();
      },
    },
  };
}
