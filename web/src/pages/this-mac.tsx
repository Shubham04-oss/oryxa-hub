// Settings → This Mac: the person's own Claude, the workspace folder, opening at login and the Mac
// app's shortcuts. Only the Mac app shows it (data/this-mac.ts).
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { type Check, comesBack, signIn, signInUnderWay, type ThisMac } from "../data/this-mac.ts";
import { Icon, SaveStatus, Switch, useSave } from "../ui.tsx";

// Where the Mac app keeps what the agent makes: desktop/src/this-mac.ts.
const workspace = "~/Oryxa/Workspace";

// The page items and Toggle Sidebar in the Mac app's menu: desktop/src/main.ts.
const shortcuts = [
  ["New chat", ["⌘", "N"]],
  ["Settings", ["⌘", ","]],
  ["Show or hide the panel", ["⌃", "⌘", "S"]],
] as const;

export function ThisMacTab({ mac }: { mac: ThisMac }) {
  const [version, setVersion] = useState("");
  const [atLogin, setAtLogin] = useState<boolean>();
  const [saving, save] = useSave();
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
      <Claude mac={mac} />
      <p className="settings-note">Your login stays with Claude. We never read it.</p>
      <div className="settings-box">
        <div className="settings-row">
          <span className="settings-what">
            <strong>Workspace</strong>
            <span className="caption">{workspace}</span>
          </span>
          <button type="button" className="button pill" onClick={() => void mac.openWorkspace()}>
            Open
          </button>
        </div>
        <div className="settings-row">
          <strong className="settings-what">Open at login</strong>
          {saving === "failed" && <SaveStatus state={saving} />}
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
    </>
  );
}

type Look = Check | { status: "checking" | "signing" | "no_answer" };

const lines: Record<Exclude<Look["status"], "limit">, string> = {
  checking: "Checking",
  ready: "Your agent uses your own plan.",
  signed_out: "You’re signed out.",
  signing: "Finish in your browser.",
  not_installed: "Claude Code isn’t on this Mac.",
  too_old: "Claude Code is too old. Update it first.",
  no_answer: "Couldn’t check.",
};

function lineOf(look: Look): string {
  if (look.status !== "limit") return lines[look.status];
  const when = comesBack(look.until);
  return when ? `Used up. It resets ${when}.` : "Used up.";
}

/** The person's own Claude: what it can do now, and the one button that helps. */
function Claude({ mac }: { mac: ThisMac }) {
  const [look, setLook] = useState<Look>({ status: "checking" });
  const check = useCallback(() => {
    setLook({ status: "checking" });
    return mac.claude().then(setLook, () => setLook({ status: "no_answer" }));
  }, [mac]);
  const waitForSignIn = useCallback(
    (answer: Promise<Check>) => {
      setLook({ status: "signing" });
      // A sign-in that broke says nothing about Claude, so look again.
      return answer.then(setLook, check);
    },
    [check],
  );
  useEffect(() => {
    const answer = signInUnderWay();
    void (answer ? waitForSignIn(answer) : check());
  }, [check, waitForSignIn]);

  // "Use our cloud" joins `limit` once one chat runs on both (ORY-394); until then it would do nothing.
  const buttons: Partial<Record<Look["status"], ReactNode>> = {
    ready: (
      <span className="settings-ok">
        <Icon name="check" />
        Connected
      </span>
    ),
    signing: <Icon name="spinner" />,
    signed_out: (
      <button
        type="button"
        className="button pill solid"
        onClick={() => void waitForSignIn(signIn(mac))}
      >
        Sign in
      </button>
    ),
    not_installed: (
      <>
        <CheckAgain onClick={check} />
        <a className="button pill solid" href="https://claude.com/product/claude-code">
          Get it
        </a>
      </>
    ),
    too_old: <CheckAgain onClick={check} />,
    no_answer: <CheckAgain onClick={check} />,
  };
  return (
    <div className="settings-box settings-row settings-card">
      <span className="settings-face">
        <ClaudeMark />
      </span>
      <span className="settings-what" role="status">
        <strong>Claude</strong>
        <span className="settings-line">{lineOf(look)}</span>
      </span>
      {buttons[look.status]}
    </div>
  );
}

const CheckAgain = (props: { onClick: () => unknown }) => (
  <button type="button" className="button pill" onClick={() => void props.onClick()}>
    Check again
  </button>
);

/** Claude's own logo, in its own colour. The one use of that colour. */
const ClaudeMark = () => (
  <svg className="claude-mark" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
    <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" />
  </svg>
);
