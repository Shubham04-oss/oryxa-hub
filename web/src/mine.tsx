// What the person said: their words in a soft box at the right, cut where they are very long, and over
// them the files that went along.
import { useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CitedWords } from "./cited.tsx";
import { FileChip } from "./parts/file.tsx";

export type SentFile = { filename: string; mediaType?: string; size?: number };

/** Nine lines are said whole. Of more there are eight, and a way to the rest. */
const WHOLE = 9 * 22;

/** `to` is the agent they were for, where they were for one. */
export function MineWords({ text, to }: { text: string; to?: string }) {
  const id = useId();
  const words = useRef<HTMLParagraphElement>(null);
  const [isLong, setIsLong] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  // By the page itself, as a narrow window makes more lines of the same words. Told before it is painted, and
  // only of what is near: asked of each message as it comes, a long chat lays them out one after the other.
  useLayoutEffect(() => {
    const el = words.current;
    if (!el) return;
    const watch = new ResizeObserver(() => flushSync(() => setIsLong(el.scrollHeight > WHOLE + 1)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <div className="message-mine" data-cut={(isLong && !isOpen) || undefined}>
      <p id={id} ref={words} className="selectable">
        <CitedWords text={text} to={to} />
      </p>
      {isLong && (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={id}
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

export const MineFiles = ({ files }: { files: readonly SentFile[] }) => (
  <ul className="message-files" aria-label="Files you sent">
    {files.map(({ filename, mediaType, size }, index) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: two files can have one name.
      <li key={`${index} ${filename}`}>
        <FileChip name={filename} type={mediaType} size={size} />
      </li>
    ))}
  </ul>
);
