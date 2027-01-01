// A file the agent made, as a card in its reply: its name, its size and Download.
import type { EveMessage } from "eve/react";
import { useId, useState } from "react";
import { HubError } from "./data/auth.ts";
import { turnComputer } from "./data/browser.ts";
import { downloadFile, type GivenFile } from "./data/files.ts";
import { drawingOf } from "./parts/about.ts";
import { Drawing } from "./parts/drawing.tsx";
import { sizeOf } from "./parts/file.tsx";
import { field, plural } from "./tool-row.tsx";
import { Button, Icon } from "./ui.tsx";

/** The files a reply gave the person, each as it was last: one given again has changed. */
export function filesIn(parts: EveMessage["parts"]): GivenFile[] {
  const files = new Map<unknown, GivenFile>();
  for (const part of parts) {
    if (part.type !== "tool" || part.name !== "share_file" || part.state !== "completed") continue;
    const [path, name, size, sha256] = ["path", "name", "size", "sha256"].map((key) =>
      field(part.output, key),
    );
    if (typeof path !== "string" || typeof name !== "string") continue;
    if (typeof size !== "number" || typeof sha256 !== "string") continue;
    const count = (key: string) => {
      const n = field(part.output, key);
      return typeof n === "number" ? { [key]: n } : {};
    };
    files.set(path, { path, name, size, sha256, ...count("pages"), ...count("sheets") });
  }
  return [...files.values()];
}

/** "1 page, 62 KB" */
export const factsOf = ({ size, pages, sheets }: GivenFile) =>
  [pages && plural(pages, "page"), sheets && plural(sheets, "sheet"), sizeOf(size)]
    .filter(Boolean)
    .join(", ");

const ASLEEP = "computer_asleep";
const NO_COMPUTER = "Cannot reach the cloud computer. Try again.";
const CHANGED = "This file has changed since. Ask your agent for it again.";
const GONE = "This file is no longer on the cloud computer. Ask your agent for it again.";
/** Why there is no download, by the hub's code (agent/lib/hub-routes.ts). */
const SAYS: Record<string, string> = {
  [ASLEEP]: "The cloud computer is asleep.",
  computer_unreachable: NO_COMPUTER,
  // As it says that it could not be woken.
  browser_unavailable: NO_COMPUTER,
  file_changed: CHANGED,
  // A folder or a link stands there now.
  file_refused: CHANGED,
  file_gone: GONE,
  computer_not_found: GONE,
  file_too_large: "This file is over 8 MB now, too large to download.",
};

/** Has it downloaded, from a computer that may sleep: what the button says, and why there is none yet. */
export function useDownload(file: GivenFile) {
  const [busy, setBusy] = useState(false);
  const [no, setNo] = useState<string>();
  const asleep = no === ASLEEP;
  const get = async () => {
    setBusy(true);
    try {
      if (asleep) await turnComputer(true);
      await downloadFile(file);
      setNo(undefined);
    } catch (error) {
      setNo(error instanceof HubError ? error.code : "failed");
    }
    setBusy(false);
  };
  const now = asleep ? "Waking the computer…" : "Getting it…";
  const says = busy ? now : asleep ? "Wake it and download" : "Download";
  const why = no && ((Object.hasOwn(SAYS, no) && SAYS[no]) || "Could not download it. Try again.");
  return { get, busy, says, asleep, why: busy ? undefined : why };
}

export function FileCard({ file }: { file: GivenFile }) {
  const titleId = useId();
  const { get, busy, says, asleep, why } = useDownload(file);
  return (
    <section className="file-card" aria-labelledby={titleId} aria-busy={busy}>
      <Drawing name={drawingOf(file.name)} size={36} />
      <div className="file-card-says">
        <h2 id={titleId} className="cut">
          {file.name}
        </h2>
        <p>{factsOf(file)}</p>
      </div>
      <Button waiting={busy} onClick={get}>
        <Icon name="down" size={14} pen={2} />
        {says}
      </Button>
      {why && (
        <p className={asleep ? "caption" : "error"} role={asleep ? "status" : "alert"}>
          {why}
        </p>
      )}
    </section>
  );
}
