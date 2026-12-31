// Search over the whole window, from anywhere: ⌘K, the sidebar, Home, or the Mac app's own menu.
// ponytail: only chats, agents and teammates by their name. What was said (data/search.ts), the rows as
// drawn and "Ask Atlas" (Find, FindSome, FindNone) are for who builds the pages.
import { Dialog } from "@base-ui/react/dialog";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useAgents } from "./agents.tsx";
import type { ChatSummary } from "./data/chats.ts";
import type { TeamMember } from "./data/team.ts";
import { memberDisplayName } from "./pages/team.tsx";
import { useTabs } from "./tabs.tsx";

/** What the Mac app's menu sends too (desktop/src/menus.ts), so there is one way in. */
const ASKED = "oryxa-hub:search";
export const askFind = () => dispatchEvent(new Event(ASKED));

export function Find(props: { chats?: readonly ChatSummary[]; team?: readonly TeamMember[] }) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const { all = [] } = useAgents();
  const { talkTo } = useTabs();
  const navigate = useNavigate();
  useEffect(() => {
    const ask = () => setOpen(true);
    const key = (event: KeyboardEvent) => {
      const isPlain = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
      if (!isPlain || event.key.toLowerCase() !== "k" || event.defaultPrevented) return;
      event.preventDefault();
      ask();
    };
    addEventListener(ASKED, ask);
    addEventListener("keydown", key);
    return () => {
      removeEventListener(ASKED, ask);
      removeEventListener("keydown", key);
    };
  }, []);
  const chief = all.find(({ main }) => main)?.name ?? "your agent";
  const rows = [
    ...(props.chats ?? [])
      .filter(({ main }) => !main)
      .map(({ id, title }) => ({
        ...{ id, name: title, says: "Chat" },
        go: () => void navigate({ to: "/chat/$id", params: { id } }),
      })),
    ...all.map((agent) => ({
      ...{ id: agent.id ?? "", name: agent.name, says: "Agent", go: () => talkTo(agent) },
    })),
    ...(props.team ?? []).map((mate) => ({
      ...{ id: mate.id, name: memberDisplayName(mate), says: "Teammate" },
      go: () => void navigate({ to: "/teammates/$id", params: { id: mate.id } }),
    })),
  ];
  const wanted = words.trim().toLowerCase();
  const found = wanted ? rows.filter(({ name }) => name.toLowerCase().includes(wanted)) : [];
  const pick = (row: (typeof rows)[number] | undefined) => {
    if (!row) return;
    setOpen(false);
    row.go();
  };
  return (
    <Dialog.Root
      open={open}
      onOpenChange={setOpen}
      // Empty the next time, and not while it goes.
      onOpenChangeComplete={(open) => !open && setWords("")}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="find-dim" data-over />
        <Dialog.Popup className="find">
          <Dialog.Title className="sr-only">Search</Dialog.Title>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              pick(found[0]);
            }}
          >
            <input
              className="find-field"
              aria-label={`Search, or ask ${chief}`}
              placeholder={`Search, or ask ${chief}`}
              value={words}
              onChange={(event) => setWords(event.target.value)}
            />
          </form>
          {wanted && (
            <ul className="find-list" aria-label="Found">
              {found.slice(0, 8).map((row) => (
                <li key={`${row.says} ${row.id}`}>
                  <button type="button" className="find-row" onClick={() => pick(row)}>
                    <span className="trunc">{row.name}</span>
                    <span>{row.says}</span>
                  </button>
                </li>
              ))}
              {!found.length && <li className="find-none">Nothing is called that.</li>}
            </ul>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
