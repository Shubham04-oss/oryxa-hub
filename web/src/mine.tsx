// What the person said: their words in a soft box at the right, cut where they are very long, and over
// them the files that went along.
import { useId, useLayoutEffect, useRef, useState } from "react";
import { FileChip } from "./parts/file.tsx";

export type SentFile = { filename: string; mediaType?: string; size?: number };

/** Nine lines are said whole. Of more there are eight, and a way to the rest. */
const WHOLE = 9 * 22;

export function MineWords({ text }: { text: string }) {
  const id = useId();
  const words = useRef<HTMLParagraphElement>(null);
  const [isLong, setIsLong] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  // By the page itself, as a narrow window makes more lines of the same words.
  useLayoutEffect(() => {
    const el = words.current;
    if (!el) return;
    const look = () => setIsLong(el.scrollHeight > WHOLE + 1);
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <div className="message-mine" data-cut={(isLong && !isOpen) || undefined}>
      <p id={id} ref={words} className="selectable">
        {text}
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
