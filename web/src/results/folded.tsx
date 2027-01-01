// A long text, cut where it has been said what it is about, with a way to the rest.
import { type ReactNode, useState } from "react";

/** More than this is long, by letters or by lines. */
const isLong = (text: string) => text.length > 420 || text.split("\n").length > 9;

export function Folded({ text, children }: { text: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!isLong(text)) return children;
  return (
    <>
      <div className="folded" data-open={open}>
        {children}
      </div>
      <button
        type="button"
        className="folded-more"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "Show less" : "Show all"}
      </button>
    </>
  );
}
