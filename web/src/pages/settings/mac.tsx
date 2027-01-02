// Settings → This Mac: the folder their agents work in, the shortcut for a quick ask, opening at login, and
// the shortcuts of the Mac app. Only the Mac app shows it (data/this-mac.ts).
import { useCallback, useEffect, useState } from "react";
import {
  firstWorkspace,
  isOldMac,
  type OwnTools,
  type Shortcut,
  type ThisMac,
} from "../../data/this-mac.ts";
import { Select } from "../../menu.tsx";
import { Button, Icon, NotSaved, Switch, useSave } from "../../ui.tsx";
import { Block, Page, Row, RowWrong } from "./parts.tsx";

/** The menu of the Mac app has them (desktop/src/menus.ts), and Search is the page's own there too. */
const shortcuts = () =>
  [
    ["Main chat", ["⌘", "N"]],
    ["Search", ["⌘", "K"]],
    ["Settings", ["⌘", ","]],
    // An app before 0.7.0 calls what it shows a panel.
    [`Show or hide the ${isOldMac() ? "panel" : "sidebar"}`, ["⌃", "⌘", "S"]],
  ] as const;
/** Drawn as on the Mac's own keys: the app's font has neither, and the next one's ⌃ may be a tiny "^". */
const drawn: Record<string, string> = {
  "⌃": "M5 11.5l7-7 7 7",
  "⌘": "M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z",
};

function Key({ name }: { name: string }) {
  if (!drawn[name]) return <kbd>{name}</kbd>;
  return (
    <kbd>
      <svg
        width={12}
        height={12}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={drawn[name]} />
      </svg>
      <span className="sr-only">{name}</span>
    </kbd>
  );
}

export function MacPage({ mac }: { mac: ThisMac }) {
  const [version, setVersion] = useState("");
  const [atLogin, setAtLogin] = useState<boolean>();
  const [failed, save] = useSave();
  const readLogin = useCallback(() => mac.opensAtLogin().then(setAtLogin, () => {}), [mac]);
  useEffect(() => {
    mac.version().then(setVersion, () => {});
    void readLogin();
  }, [mac, readLogin]);
  return (
    <Page drawing="mac" title="This Mac" line={version ? `Version ${version}` : "\u00a0"}>
      <Block head="On this Mac" half>
        <Workspace mac={mac} />
        <TheirTools mac={mac} />
        <QuickAsk mac={mac} />
        <Row name="Open at login" wrong={failed && <NotSaved />}>
          {atLogin !== undefined && (
            <Switch
              label="Open at login"
              on={atLogin}
              // What the Mac says afterwards, whatever was asked: macOS can keep its own setting.
              onChange={(on) => void save(() => mac.openAtLogin(on)).then(readLogin)}
            />
          )}
        </Row>
      </Block>
      <Block head="Shortcuts" half>
        {shortcuts().map(([what, keys]) => (
          <Row key={what} name={what} finds={false}>
            <span className="set-keys">
              {keys.map((key) => (
                <Key key={key} name={key} />
              ))}
            </span>
          </Row>
        ))}
      </Block>
    </Page>
  );
}

/** The one folder their agents may change without asking; empty until the Mac has said which. */
export function useWorkspace(mac: ThisMac): [string, (path: string) => void] {
  const [path, setPath] = useState(mac.workspace ? "" : firstWorkspace);
  useEffect(() => {
    mac.workspace?.().then(setPath, () => setPath(firstWorkspace));
  }, [mac]);
  return [path, setPath];
}

function Workspace({ mac }: { mac: ThisMac }) {
  const [path, setPath] = useWorkspace(mac);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const [failed, save] = useSave();
  const pick = async () => {
    setError("");
    setPicking(true);
    await save(async () => {
      const picked = await mac.chooseWorkspace?.();
      if (picked && "error" in picked) setError(picked.error);
      else if (picked) setPath(picked.path);
    });
    setPicking(false);
  };
  return (
    <Row
      name="Workspace"
      line={<span className="selectable">{path || "\u00a0"}</span>}
      wrong={
        <>
          {error && <RowWrong>{error}</RowWrong>}
          {failed && <NotSaved />}
        </>
      }
      wide
    >
      <span className="set-buttons">
        <Button
          kind="quiet"
          size={32}
          aria-label="Open the workspace"
          onClick={() => void mac.openWorkspace().catch(() => undefined)}
        >
          Open
        </Button>
        {mac.chooseWorkspace && (
          <Button
            kind="quiet"
            size={32}
            aria-label="Change the workspace…"
            waiting={picking}
            onClick={() => void pick()}
          >
            Change…
          </Button>
        )}
      </span>
    </Row>
  );
}

const list = new Intl.ListFormat("en-GB");
/** As many names as fit in a row. */
const NAMED = 4;

/** What they set up in their own AI apps, which every agent here can use, and the one choice for all of it. */
function TheirTools({ mac }: { mac: ThisMac }) {
  const [now, setNow] = useState<OwnTools>();
  const [failed, save] = useSave();
  useEffect(() => {
    mac.ownTools?.().then(setNow, () => {});
  }, [mac]);
  if (!now) return null;
  const names = now.found.map(({ name }) => name);
  const more = names.length - NAMED;
  const named = more > 1 ? [...names.slice(0, NAMED), `${more} more`] : names;
  const from = new Set(now.found.map(({ from }) => from));
  return (
    <Row
      name="Your own tools"
      line={
        names.length
          ? `${list.format(named)}, from ${list.format(from)}`
          : "None yet. Those you set up in Claude Code, Codex, Claude Desktop or Cursor show here"
      }
      wrong={failed && <NotSaved />}
    >
      <button
        type="button"
        className="pick"
        aria-label={`Your own tools: ${now.allows}`}
        aria-haspopup="menu"
        onClick={() =>
          void save(async () => {
            const next = await mac.chooseOwnTools?.();
            if (next) setNow(next);
          })
        }
      >
        <span className="cut">{now.allows}</span>
        <Icon name="up-down" size={12} />
      </button>
    </Row>
  );
}

/** The shortcut for a quick ask, from any app. An app that has none shows no row. */
function QuickAsk({ mac }: { mac: ThisMac }) {
  const [now, setNow] = useState<Shortcut>();
  const [failed, save] = useSave();
  useEffect(() => {
    mac.shortcut?.().then(setNow, () => {});
  }, [mac]);
  if (!now) return null;
  const name = now.choices.find(({ value }) => value === now.value)?.name ?? now.value;
  return (
    <Row
      name="Quick ask"
      // The small one under the menu bar's icon, which an app before 0.7.0 has not.
      line={`Opens a ${mac.menuBar ? "small window" : "new chat"} from any app`}
      wrong={
        <>
          {now.taken && <RowWrong>Another app uses {name}. Pick another one.</RowWrong>}
          {failed && <NotSaved />}
        </>
      }
    >
      <Select
        label="Quick ask shortcut"
        width={150}
        value={now.value}
        none={name}
        options={now.choices.map(({ value, name }) => ({ id: value, name }))}
        onPick={(value) =>
          void save(async () => {
            const next = await mac.setShortcut?.(value);
            if (next) setNow(next);
          })
        }
      />
    </Row>
  );
}
