// @vitest-environment happy-dom
// Settings → This Mac: the workspace folder and the quick ask shortcut, which live in the Mac app and
// change only there. The rest of the page is tested in settings.test.tsx.
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import {
  type Check,
  check,
  looksOf,
  momentOf,
  type Shortcut,
  signIn,
  type ThisMac,
} from "./data/this-mac.ts";
import { MacPage } from "./pages/settings/mac.tsx";
import { draw, named, press } from "./test-kit.tsx";

const choices = [
  { value: "Alt+Shift+Space", name: "⌥⇧Space" },
  { value: "CommandOrControl+Shift+O", name: "⇧⌘O" },
  { value: "Off", name: "Off" },
];
type Picked = Awaited<ReturnType<NonNullable<ThisMac["chooseWorkspace"]>>>;

/** The bridge of a Mac app from before either could change. */
const older = () =>
  ({
    version: async () => "0.1.0",
    check: async () => ({ status: "ready" as const }),
    signIn: async () => ({ status: "ready" as const }),
    openWorkspace: vi.fn(async () => {}),
    opensAtLogin: async () => false,
    openAtLogin: async () => {},
  }) satisfies ThisMac;

function bridge() {
  let value = "Alt+Shift+Space";
  const now = (): Shortcut => ({ value, taken: false, choices });
  return {
    ...older(),
    workspace: vi.fn(async () => "~/Projects/site"),
    chooseWorkspace: vi.fn(async (): Promise<Picked> => ({ path: "~/Projects/shop" })),
    shortcut: vi.fn(async () => now()),
    setShortcut: vi.fn(async (next: string) => {
      value = next;
      return now();
    }),
  } satisfies ThisMac;
}
const session = { person: { id: "p1" } } as unknown as Session;
const show = (mac: ThisMac) =>
  draw(
    <SessionProvider value={session}>
      <MacPage mac={mac} />
    </SessionProvider>,
  );
const alerts = (page: HTMLElement) =>
  [...page.querySelectorAll("[role=alert]")].map((el) => el.textContent);

describe("the workspace", () => {
  it("shows the folder the Mac says, and opens it", async () => {
    const mac = bridge();
    const page = await show(mac);
    expect(page.textContent).toContain("~/Projects/site");
    expect(page.textContent).not.toContain("~/Oryxa/Workspace");
    await press("button", "Open the workspace", page);
    expect(mac.openWorkspace).toHaveBeenCalledTimes(1);
  });

  it("stays as it is when the Mac can't open the folder", async () => {
    // Not a mock, which would handle the rejection itself: Vitest fails the run on one nobody handles.
    const openWorkspace = () => Promise.reject(new Error("no such folder"));
    const page = await show({ ...bridge(), openWorkspace });
    await press("button", "Open the workspace", page);
    expect(page.textContent).toContain("~/Projects/site");
  });

  it("shows the first folder when the Mac doesn't say which", async () => {
    const mac = bridge();
    mac.workspace.mockRejectedValueOnce(new Error("no handler"));
    expect((await show(mac)).textContent).toContain("~/Oryxa/Workspace");
  });

  it("shows the folder they pick, and only one dialog at a time", async () => {
    const mac = bridge();
    let answer: (picked: Picked) => void = () => {};
    mac.chooseWorkspace.mockImplementation(() => new Promise((done) => (answer = done)));
    const page = await show(mac);
    await press("button", "Change the workspace…", page);
    await press("button", "Change the workspace…", page);
    expect(mac.chooseWorkspace).toHaveBeenCalledTimes(1);
    // The page names no folder: the Mac's own dialog does.
    expect(mac.chooseWorkspace).toHaveBeenCalledWith();
    await act(async () => answer({ path: "~/Projects/shop" }));
    expect(page.textContent).toContain("~/Projects/shop");
    expect(alerts(page)).toEqual([]);
  });

  it("says why a folder may not be one, until they pick another", async () => {
    const mac = bridge();
    const error = "Your agent can’t work there.";
    mac.chooseWorkspace.mockResolvedValueOnce({ error });
    const page = await show(mac);
    await press("button", "Change the workspace…", page);
    expect(alerts(page)).toEqual([error]);
    expect(page.textContent).toContain("~/Projects/site");
    await press("button", "Change the workspace…", page);
    expect(alerts(page)).toEqual([]);
    expect(page.textContent).toContain("~/Projects/shop");
  });

  it("changes nothing when they cancel, and says when it could not be kept", async () => {
    const mac = bridge();
    mac.chooseWorkspace.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("disk full"));
    const page = await show(mac);
    await press("button", "Change the workspace…", page);
    expect(alerts(page)).toEqual([]);
    expect(page.textContent).toContain("~/Projects/site");
    await press("button", "Change the workspace…", page);
    expect(alerts(page)).toEqual(["Could not save. Try again."]);
    expect(page.textContent).toContain("~/Projects/site");
  });
});

describe("their own tools", () => {
  const found = [
    { name: "files", from: "Claude Code" },
    { name: "postgres", from: "Codex" },
    { name: "linear", from: "Claude Code" },
  ];
  const ask = { allows: "Ask every time", found };

  it("says which there are and where from, and the one choice for all of them", async () => {
    const mac = { ...bridge(), ownTools: async () => ask, chooseOwnTools: vi.fn(async () => ask) };
    const page = await show(mac);
    expect(page.textContent).toContain("files, postgres and linear, from Claude Code and Codex");
    expect(named("button", "Your own tools: Ask every time", page)).toBeDefined();
  });

  it("changes as it was picked in the Mac's own menu, of which the page says nothing", async () => {
    const chooseOwnTools = vi.fn(async () => ({ ...ask, allows: "Allow read-only" }));
    const page = await show({ ...bridge(), ownTools: async () => ask, chooseOwnTools });
    await press("button", "Your own tools: Ask every time", page);
    expect(chooseOwnTools).toHaveBeenCalledWith();
    expect(named("button", "Your own tools: Allow read-only", page)).toBeDefined();
  });

  it("stays as it is, and says so, when the Mac could not keep it", async () => {
    const chooseOwnTools = () => Promise.reject(new Error("disk full"));
    const page = await show({ ...bridge(), ownTools: async () => ask, chooseOwnTools });
    await press("button", "Your own tools: Ask every time", page);
    expect(alerts(page)).toEqual(["Could not save. Try again."]);
    expect(named("button", "Your own tools: Ask every time", page)).toBeDefined();
  });

  it("names the first few of many, and where to set one up when there are none", async () => {
    const many = Array.from({ length: 9 }, (_, n) => ({ name: `s${n + 1}`, from: "Cursor" }));
    const line = async (found: typeof many) =>
      (await show({ ...bridge(), ownTools: async () => ({ ...ask, found }) })).textContent;
    expect(await line(many)).toContain("s1, s2, s3, s4 and 5 more, from Cursor");
    expect(await line([])).toContain(
      "None yet. Those you set up in Claude Code, Codex, Claude Desktop or Cursor show here",
    );
  });

  it("has no row in an app before it", async () => {
    expect((await show(bridge())).textContent).not.toContain("Your own tools");
  });
});

describe("the quick ask shortcut", () => {
  const picked = () =>
    [...document.querySelectorAll('[role=menuitemradio][aria-checked="true"]')].map((el) =>
      el.textContent?.trim(),
    );

  it("says what it opens, which is a new chat in an app without the small window", async () => {
    expect((await show(bridge())).textContent).toContain("Opens a new chat from any app");
    const page = await show({ ...bridge(), menuBar: {} as ThisMac["menuBar"] });
    expect(page.textContent).toContain("Opens a small window from any app");
  });

  it("shows the one they have, and takes another", async () => {
    const mac = bridge();
    const page = await show(mac);
    await press("button", "Quick ask shortcut: ⌥⇧Space", page);
    expect(picked()).toEqual(["⌥⇧Space"]);
    await press("menuitemradio", "Off");
    expect(mac.setShortcut).toHaveBeenCalledWith("Off");
    expect(named("button", "Quick ask shortcut: Off", page)).toBeDefined();
    expect(alerts(page)).toEqual([]);
  });

  it("says when another app holds it", async () => {
    const mac = bridge();
    mac.shortcut.mockResolvedValue({ value: "Alt+Shift+Space", taken: true, choices });
    const page = await show(mac);
    expect(alerts(page)).toEqual(["Another app uses ⌥⇧Space. Pick another one."]);
    await press("button", "Quick ask shortcut: ⌥⇧Space", page);
    await press("menuitemradio", "⇧⌘O");
    expect(alerts(page)).toEqual([]);
  });

  it("keeps the last one in an app that can't change it", async () => {
    const mac: ThisMac = { ...bridge(), setShortcut: undefined };
    const page = await show(mac);
    await press("button", "Quick ask shortcut: ⌥⇧Space", page);
    await press("menuitemradio", "Off");
    expect(named("button", "Quick ask shortcut: ⌥⇧Space", page)).toBeDefined();
  });

  it("keeps the last one when the Mac can't save another", async () => {
    const mac = bridge();
    mac.setShortcut.mockRejectedValue(new Error("disk full"));
    const page = await show(mac);
    await press("button", "Quick ask shortcut: ⌥⇧Space", page);
    await press("menuitemradio", "Off");
    expect(alerts(page)).toEqual(["Could not save. Try again."]);
    expect(named("button", "Quick ask shortcut: ⌥⇧Space", page)).toBeDefined();
  });
});

it("works in an older Mac app, which has one folder and no shortcut", async () => {
  const mac = older();
  const page = await show(mac);
  expect(page.textContent).toContain("~/Oryxa/Workspace");
  await press("button", "Open the workspace", page);
  expect(mac.openWorkspace).toHaveBeenCalledTimes(1);
  expect(named("button", "Change the workspace…", page)).toBeUndefined();
  expect(page.textContent).not.toContain("Quick ask");
});

describe("what the Mac said of an app, kept for the whole page", () => {
  /** A Mac that answers when the test says so, each look in its own time. */
  function slow() {
    const answers: ((now: Check) => void)[] = [];
    const later = () => new Promise<Check>((done) => void answers.push(done));
    const mac: ThisMac = { ...older(), check: later, signIn: later };
    return { mac, answers, says: () => looksOf(mac).claude.status };
  }

  it("is the newest look's, whichever answers first", async () => {
    const { mac, answers, says } = slow();
    const looks = [check(mac, "claude"), check(mac, "claude")];
    answers[1]({ status: "ready" });
    answers[0]({ status: "signed_out" });
    await Promise.all(looks);
    expect(says()).toBe("ready");
  });

  it("a look while they sign in counts only if they are in by then", async () => {
    const { mac, answers, says } = slow();
    const over = signIn(mac, "claude");
    void signIn(mac, "claude");
    expect(answers).toHaveLength(1);
    const looks = [check(mac, "claude")];
    answers[1]({ status: "signed_out" });
    await looks[0];
    expect(says()).toBe("signing");
    looks.push(check(mac, "claude"));
    answers[2]({ status: "ready" });
    await looks[1];
    expect(says()).toBe("ready");
    answers[0]({ status: "ready" });
    await over;
    expect(says()).toBe("ready");
  });
});

describe("the time a saved reply names", () => {
  it("is the moment the hub wrote there, in any time zone and month, by summer time and not", () => {
    for (const timeZone of ["UTC", "Asia/Kolkata", "America/New_York", "Pacific/Auckland"])
      for (let month = 0; month < 12; month++) {
        const at = new Date(Date.UTC(2026, month, 28, 13, 5));
        // As `clock` does it (agent/lib/mac-model.ts).
        const how = { dateStyle: "medium", timeStyle: "short", timeZone } as const;
        const said = new Intl.DateTimeFormat("en-GB", how).format(at);
        expect(momentOf(said, timeZone), `${said} ${timeZone}`).toBe(at.toISOString());
      }
    // The hub names UTC where it knows no zone of theirs, whatever they have picked since.
    expect(momentOf("24 Dec 2026, 18:00 UTC", "Asia/Tokyo")).toBe("2026-12-24T18:00:00.000Z");
  });

  it("is right on both sides of a night the clocks change", () => {
    const zone = "America/New_York";
    expect(momentOf("1 Nov 2026, 00:30", zone)).toBe("2026-11-01T04:30:00.000Z");
    expect(momentOf("1 Nov 2026, 03:00", zone)).toBe("2026-11-01T08:00:00.000Z");
    expect(momentOf("8 Mar 2026, 01:00", zone)).toBe("2026-03-08T06:00:00.000Z");
    expect(momentOf("8 Mar 2026, 04:00", zone)).toBe("2026-03-08T08:00:00.000Z");
  });

  it("is none where there is nothing to read, or no such zone", () => {
    for (const [said, zone] of [
      ["", "UTC"],
      ["soon", "UTC"],
      ["24 Dec 2026, 18:00", "Mars/Olympus"],
    ])
      expect(momentOf(said ?? "", zone), said).toBeUndefined();
  });
});
