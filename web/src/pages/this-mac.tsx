// Settings → This Mac: the person's own Claude and Codex, the workspace folder, the quick ask shortcut,
// opening at login and the Mac app's shortcuts. Only the Mac app shows it (data/this-mac.ts).
import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  type App,
  type Check,
  comesBack,
  type Shortcut,
  signIn,
  signInUnderWay,
  type ThisMac,
} from "../data/this-mac.ts";
import { Menu } from "../menu.tsx";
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
          <OwnPlan mac={mac} app="claude" />
          <OwnPlan mac={mac} app="codex" />
        </div>
        <p className="settings-note">Your logins stay with Claude and Codex. We never read them.</p>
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
                      <kbd key={key}>{key}</kbd>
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

/** Each app: its name, the program it needs on the Mac, where to get that, and its own logo. */
export const apps = {
  claude: {
    name: "Claude",
    program: "Claude Code",
    get: "https://claude.com/product/claude-code",
    logo: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
  },
  codex: {
    name: "Codex",
    program: "Codex",
    get: "https://developers.openai.com/codex/cli",
    logo: "M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z",
  },
};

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

/** The shortcut that opens a new chat from any app. An app that has none shows no row. */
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
        <span className="caption">Opens a new chat from any app.</span>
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

export type Look = Check | { status: "checking" | "signing" | "no_answer" };

export function lineOf(look: Look, program: string): string {
  switch (look.status) {
    case "checking":
      return "Checking";
    case "ready":
      return "Your agent uses your own plan.";
    case "signed_out":
      return "You’re signed out.";
    case "signing":
      return "Finish in your browser.";
    case "not_installed":
      return `${program} isn’t on this Mac.`;
    case "too_old":
      return `${program} is too old. Update it first.`;
    case "limit": {
      const when = comesBack(look.until);
      return when ? `Used up. It resets ${when}.` : "Used up.";
    }
    case "no_answer":
      return "Couldn’t check.";
  }
}

/** The person's own Claude or Codex: what it can do now, and the one button that helps. */
function OwnPlan({ mac, app }: { mac: ThisMac; app: App }) {
  const { name, program, get, logo } = apps[app];
  const [look, setLook] = useState<Look>({ status: "checking" });
  const check = useCallback(() => {
    setLook({ status: "checking" });
    return mac.check(app).then(setLook, () => setLook({ status: "no_answer" }));
  }, [mac, app]);
  const waitForSignIn = useCallback(
    (answer: Promise<Check>) => {
      setLook({ status: "signing" });
      // A sign-in that broke says nothing about the app, so look again.
      return answer.then(setLook, check);
    },
    [check],
  );
  useEffect(() => {
    const answer = signInUnderWay(app);
    void (answer ? waitForSignIn(answer) : check());
  }, [app, check, waitForSignIn]);

  const again = (
    <Button small onClick={() => void check()}>
      Check again
    </Button>
  );
  // `limit` has no button: the box in the chat is where the person picks our cloud instead.
  const buttons: Partial<Record<Look["status"], ReactNode>> = {
    ready: (
      <span className="settings-ok">
        <Icon name="check" />
        Connected
      </span>
    ),
    signing: <Icon name="spinner" size={20} />,
    signed_out: (
      <Button small kind="do" onClick={() => void waitForSignIn(signIn(mac, app))}>
        Sign in
      </Button>
    ),
    not_installed: (
      <span className="settings-actions">
        {again}
        <a className="btn do small" href={get}>
          Get it
        </a>
      </span>
    ),
    too_old: again,
    no_answer: again,
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a card, not a form's fields.
    <div className="settings-box app-card" role="group" aria-label={name}>
      <span className="settings-face">
        <svg
          className={`logo-${app}`}
          width="20"
          height="20"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path fillRule="evenodd" clipRule="evenodd" d={logo} />
        </svg>
      </span>
      <span className="settings-what" role="status">
        <strong>{name}</strong>
        <span className="settings-line">{lineOf(look, program)}</span>
      </span>
      {buttons[look.status]}
    </div>
  );
}
