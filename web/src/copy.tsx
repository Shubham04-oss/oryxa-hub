// Copy, for a reply and for a block of code: there as the pointer or the keyboard comes near, and then a tick.
import { useEffect, useState } from "react";
import { say } from "./parts/toast.tsx";
import { IconButton } from "./ui.tsx";

const DONE_MS = 1600;

/** What a page that it is pasted into can show: the words with their form, and nothing that is only ours. */
function plainForm(from: Element): string {
  const all = from.cloneNode(true) as Element;
  for (const ours of all.querySelectorAll("button, svg, [data-ours], .sr-only")) ours.remove();
  for (const el of all.querySelectorAll("*"))
    for (const { name } of [...el.attributes]) if (name !== "href") el.removeAttribute(name);
  return all.innerHTML;
}

/** `text` as it is, and for who takes more than that the look of `from`. */
async function copy(text: string, from: readonly Element[] = []): Promise<void> {
  const { clipboard } = navigator;
  if (!from.length || typeof ClipboardItem === "undefined") return clipboard.writeText(text);
  const blob = (type: string, is: string) => new Blob([is], { type });
  await clipboard.write([
    new ClipboardItem({
      "text/plain": blob("text/plain", text),
      "text/html": blob("text/html", from.map(plainForm).join("")),
    }),
  ]);
}

export function CopyButton(props: {
  /** "Copy the reply". */
  label: string;
  className: string;
  size?: 22 | 28;
  /** Asked as it is pressed: the words, and what shows them. */
  what(button: HTMLElement): readonly [text: string, from?: readonly Element[]];
}) {
  const [isDone, setIsDone] = useState(false);
  useEffect(() => {
    if (!isDone) return;
    const soon = setTimeout(() => setIsDone(false), DONE_MS);
    return () => clearTimeout(soon);
  }, [isDone]);
  return (
    <span className={`copy ${props.className}`} data-done={isDone || undefined} data-ours>
      <IconButton
        label={props.label}
        title={isDone ? "Copied" : "Copy"}
        icon={isDone ? "check" : "copy"}
        size={props.size ?? 28}
        iconSize={props.size === 22 ? 13 : 14}
        onClick={(event) =>
          void copy(...props.what(event.currentTarget)).then(
            () => setIsDone(true),
            () => say("Could not copy."),
          )
        }
      />
      <span className="sr-only" role="status">
        {isDone && "Copied."}
      </span>
    </span>
  );
}
