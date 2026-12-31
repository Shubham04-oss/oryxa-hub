// Settings → This Mac: the person's own Claude and Codex, the workspace folder, the quick ask shortcut,
// opening at login and the Mac app's shortcuts. Only the Mac app shows it (data/this-mac.ts).
import { useCallback, useEffect, useState } from "react";
import { APPS, type App, check, type Shortcut, type ThisMac } from "../data/this-mac.ts";
import { Menu } from "../menu.tsx";
import { AppLogo, lineOf, ownApps, useLooks, WayOut } from "../own-app.tsx";
import { Button, Icon, NotSaved, Switch, useSave } from "../ui.tsx";

// Where a Mac app that can't change it keeps what the agent makes, and any other to begin with:
// desktop/src/settings.ts.
export const firstWorkspace = "~/Oryxa/Workspace";

// The page items and the panel in the Mac app's menu: desktop/src/main.ts.
const shortcuts = [
  ["New chat", ["⌘", "N"]],
  ["Settings", ["⌘", ","]],
  ["Show or hide the panel", ["⌃", "⌘", "S"]],
] as const;
/** Drawn as on the Mac's own keys: the app's font has neither, and the next one's ⌃ may be a tiny "^". */
const drawn: Record<string, string> = {
  "⌃": "M5 14.5l7-7 7 7",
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

export function ThisMacTab({ mac }: { mac: ThisMac }) {
  const [version, setVersion] = useState("");
  const [atLogin, setAtLogin] = useState<boolean>();
  const [failed, save] = useSave();
  const readLogin = useCallback(() => mac.opensAtLogin().then(setAtLogin, () => {}), [mac]);
  useEffect(() => {
    mac.version().then(setVersion, () => {});
    void readLogin();
  }, [mac, readLogin]);
  return (
    <>
      <header>
        <h2>This Mac</h2>
        <p className="settings-line">{version && `Version ${version}`}</p>
      </header>
      <div className="settings-scroll">
        <div className="settings-pair">
          {APPS.map((app) => (
            <OwnPlan key={app} mac={mac} app={app} />
          ))}
        </div>
        <p className="settings-note">
          Your logins stay with your installed apps. We never read them.
        </p>
        <div className="settings-pair">
          <section>
            <h3>On this Mac</h3>
            <div className="settings-box">
              <Workspace mac={mac} />
              <QuickAsk mac={mac} />
              <div className="settings-row two-lines">
                <strong className="settings-what">Open at login</strong>
                {failed && <NotSaved />}
                {atLogin !== undefined && (
                  <Switch
                    label="Open at login"
                    on={atLogin}
                    // What the Mac says afterwards, whatever was asked: macOS can keep its own setting.
                    onChange={(on) => void save(() => mac.openAtLogin(on)).then(readLogin)}
                  />
                )}
              </div>
            </div>
          </section>
          <section>
            <h3>Shortcuts</h3>
            <dl className="settings-box shortcuts">
              {shortcuts.map(([what, keys]) => (
                <div key={what} className="settings-row">
                  <dt>{what}</dt>
                  <dd>
                    {keys.map((key) => (
                      <Key key={key} name={key} />
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </div>
    </>
  );
}

/** The one folder the agent may change without asking, and the person's to pick. */
function Workspace({ mac }: { mac: ThisMac }) {
  const [path, setPath] = useState(mac.workspace ? "" : firstWorkspace);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const [failed, save] = useSave();
  useEffect(() => {
    mac.workspace?.().then(setPath, () => setPath(firstWorkspace));
  }, [mac]);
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
    <div className="settings-row workspace">
      <span className="settings-what">
        <strong>Workspace</strong>
        <span className="caption">{path}</span>
        {error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
        {failed && <NotSaved />}
      </span>
      <Button small onClick={() => void mac.openWorkspace().catch(() => undefined)}>
        Open folder
      </Button>
      {mac.chooseWorkspace && (
        <Button small waiting={picking} onClick={() => void pick()}>
          Change folder…
        </Button>
      )}
    </div>
  );
}

/** The shortcut to ask from any app. An app that has none shows no row. */
function QuickAsk({ mac }: { mac: ThisMac }) {
  const [now, setNow] = useState<Shortcut>();
  const [failed, save] = useSave();
  useEffect(() => {
    mac.shortcut?.().then(setNow, () => {});
  }, [mac]);
  if (!now) return null;
  const name = now.choices.find(({ value }) => value === now.value)?.name ?? now.value;
  return (
    <div className="settings-row two-lines">
      <span className="settings-what">
        <strong>Quick ask</strong>
        <span className="caption">
          {/* An app from before 0.7.0 has no small window, and opens a new chat. */}
          {mac.menuBar
            ? "Opens a small window to ask in, from any app."
            : "Opens a new chat from any app."}
        </span>
        {now.taken && (
          <span className="error" role="alert">
            Another app uses {name}. Pick another one.
          </span>
        )}
        {failed && <NotSaved />}
      </span>
      <Menu
        label="Quick ask shortcut"
        width={150}
        side="bottom"
        trigger={
          <Button small aria-label={`Quick ask shortcut: ${name}`}>
            {name}
            <Icon name="chevron" size={12} />
          </Button>
        }
        items={now.choices.map((choice) => ({
          id: choice.value,
          name: choice.name,
          picked: choice.value === now.value,
          onPick: () =>
            void save(async () => {
              const next = await mac.setShortcut?.(choice.value);
              if (next) setNow(next);
            }),
        }))}
      />
    </div>
  );
}

/** The person's own Claude or Codex: what it can do now, and the one button that helps. */
function OwnPlan({ mac, app }: { mac: ThisMac; app: App }) {
  const { name } = ownApps[app];
  const look = useLooks(mac)[app];
  useEffect(() => void check(mac, app, true), [mac, app]);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a card, not a form's fields.
    <div className="settings-box app-card" role="group" aria-label={name}>
      <span className="settings-face">
        <AppLogo app={app} size={20} />
      </span>
      <span className="settings-what" role="status">
        <strong>{name}</strong>
        <span className="settings-line">{look.again ? "Checking" : lineOf(app, look)}</span>
      </span>
      {look.status === "ready" && !look.again && (
        <span className="settings-ok">
          <Icon name="check" />
          Connected
        </span>
      )}
      {/* A used-up plan has no button: the chat is where the person picks our cloud instead. */}
      {!look.again && <WayOut mac={mac} app={app} look={look} />}
    </div>
  );
}
