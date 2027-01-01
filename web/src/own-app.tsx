// The person's own Claude and Codex as the page draws them, in Settings, the message box and the chat:
// the logo, what the Mac says of each in words, and the button that helps.
import { useCallback, useEffect, useReducer, useSyncExternalStore } from "react";
import { useSession } from "./auth.tsx";
import { useTimeZone } from "./data/frame.ts";
import {
  type App,
  check,
  checkBoth,
  hasCome,
  keptUsedUp,
  type Look,
  type Looks,
  learnOwn,
  looksOf,
  type Own,
  onLooks,
  ownOf,
  type Seat,
  signIn,
  startsAgain,
  type ThisMac,
  usedUpOf,
} from "./data/this-mac.ts";
import { Button, Icon } from "./ui.tsx";

/** Each app: its name, the program it needs on the Mac, where to get that, and its own logo. */
export const ownApps = {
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

/** An app's own logo, or a cloud for ours. Always beside its name, or named itself. */
export function AppLogo({ app, size }: { app: Seat; size: number }) {
  if (app === "cloud") return <Icon name="cloud" size={size} pen={1.8} />;
  return (
    <svg
      className={`logo-${app}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path fillRule="evenodd" clipRule="evenodd" d={ownApps[app].logo} />
    </svg>
  );
}

/** Has both looked at as the app opens, so picking is instant, and again when the person comes back. */
export function useOwnApps(): void {
  useEffect(() => {
    const mac = window.thisMac;
    if (!mac) return;
    // Installing one, or signing in to it, happens outside this window.
    const look = () => checkBoth(mac);
    look();
    addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, []);
}

/** Whether this time has come, and draws again when it does. */
export function useHasCome(time: string | undefined): boolean {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const come = hasCome(time);
  useEffect(() => {
    const left = Date.parse(time ?? "") - Date.now();
    if (!(left > 0)) return;
    // A timer can't count further than this, some 24 days: it then looks again.
    const timer = setTimeout(redraw, Math.min(left, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  });
  return come;
}

/**
 * What the Mac says of both, and what it has forgotten: a plan can be used up all the same. One whose
 * time has come is not used up any more.
 */
export function useLooks(mac: ThisMac | undefined): Looks {
  // For the words of a time, which are by their own clock.
  useTimeZone();
  const person = useSession().person?.id ?? "";
  const now = () => looksOf(mac);
  const noted = () => usedUpOf(mac);
  const listen = useCallback((tell: () => void) => onLooks(mac, tell), [mac]);
  const looks = useSyncExternalStore(listen, now, now);
  // Without a chat open, what is kept.
  const usedUp = useSyncExternalStore(listen, noted, noted) ?? keptUsedUp(person);
  const known = (app: App): Look =>
    looks[app].status === "ready" && usedUp?.app === app
      ? { ...looks[app], status: "limit", until: usedUp.until }
      : looks[app];
  const claude = known("claude");
  const codex = known("codex");
  const until = (look: Look) => (look.status === "limit" ? look.until : undefined);
  const back = { claude: useHasCome(until(claude)), codex: useHasCome(until(codex)) };
  return {
    claude: back.claude ? { status: "ready" } : claude,
    codex: back.codex ? { status: "ready" } : codex,
  };
}

/**
 * What this one says it can answer with, and with `use` what is used of the plan, asked for now. Not of
 * one that can't be asked, as it is not there or has nobody signed in.
 */
export function useOwn(
  mac: ThisMac,
  app: App | undefined,
  look: Look | undefined,
  use: boolean,
): Own {
  const now = () => ownOf(mac, app);
  const listen = useCallback((tell: () => void) => onLooks(mac, tell), [mac]);
  const answers = look?.status === "ready" || look?.status === "limit";
  useEffect(() => {
    if (app && answers) void learnOwn(mac, app, use);
  }, [mac, app, answers, use]);
  return useSyncExternalStore(listen, now, now);
}

/** How it stands, in a line. `named` where nothing beside the line says which app it is of. */
export function lineOf(app: App, look: Look, named = false): string {
  const { name, program } = ownApps[app];
  switch (look.status) {
    case "checking":
      return "Checking";
    case "ready":
      return "Your agent uses your own plan.";
    case "signed_out":
      return named ? `You’re signed out of ${name}.` : "You’re signed out.";
    case "signing":
      return "Finish in your browser.";
    case "not_installed":
      return `${program} isn’t on this Mac.`;
    case "too_old":
      return `${program} is too old. Update it first.`;
    case "limit": {
      const when = startsAgain(look.until);
      const used = named ? `Your ${name} plan is used up.` : "Used up.";
      return when ? `${used} It starts again ${when}.` : used;
    }
    case "no_answer":
      return "Could not check.";
  }
}

/** What helps with one that can't answer, if something does. */
export function WayOut(props: {
  mac: ThisMac;
  app: App;
  look: Look;
  /** 28 in a line, 32 on a page of Settings, and 34 in a row of its own, which has room for one button. */
  size?: 28 | 32 | 34;
  /** They go for this one. */
  onWant?(): void;
}) {
  const { mac, app, look, size = 28, onWant } = props;
  const { name, get } = ownApps[app];
  const isRow = size === 34;
  switch (look.status) {
    case "ready":
    case "checking":
    case "limit":
      return null;
    case "signing":
      return <Icon name="spinner" size={20} />;
    case "signed_out":
      return (
        <Button
          kind="do"
          size={size}
          aria-label={isRow ? `Sign in to ${name}` : undefined}
          onClick={() => {
            onWant?.();
            void signIn(mac, app);
          }}
        >
          Sign in
        </Button>
      );
  }
  const again = (
    <Button
      kind={isRow ? "do" : size === 32 ? "quiet" : "other"}
      size={size}
      waiting={look.again}
      onClick={() => void check(mac, app, true)}
    >
      Check again
    </Button>
  );
  if (look.status !== "not_installed") return again;
  const gets = (
    <a
      className="btn do"
      data-size={size}
      href={get}
      aria-label={isRow ? `Get it: ${name}` : undefined}
      onClick={onWant}
    >
      {size === 32 ? `Get ${name}` : "Get it"}
    </a>
  );
  if (isRow) return gets;
  return (
    <span className="set-buttons">
      {again}
      {gets}
    </span>
  );
}
