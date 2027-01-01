// @vitest-environment happy-dom
// The message box by itself: whom it is for, what goes along, its one button, how high it is; then who
// answers and with what, what was sent, and a new chat.
import { act, useRef, useState } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentView } from "./agents.tsx";
import { SessionProvider } from "./auth.tsx";
import { Composer } from "./composer.tsx";
import type { FilePart } from "./data/chats.ts";
import {
  keepSeat,
  keptLikes,
  type Likes,
  likedOf,
  type Model,
  nearestEnd,
  type PlanUse,
  type Seat,
  seatHeaders,
  startsAgain,
  type ThisMac,
  type Work,
} from "./data/this-mac.ts";
import { MineFiles, MineWords } from "./mine.tsx";
import { NewChat } from "./new-chat.tsx";
import { useOwnApps } from "./own-app.tsx";
import { PlanProvider } from "./panel.tsx";
import { linesIn, planOf, roomOf } from "./room.ts";
import { SeatPicker } from "./seat.tsx";
import { draw, key, named, noop, openSeats, pickSeat, press, seatSays, type } from "./test-kit.tsx";

const agent = (id: string, more: Partial<AgentView> = {}): AgentView => ({
  ...{ id, main: id === "Atlas", name: id, named: true, character: 0, job: "", instructions: "" },
  ...{ permission: "ask", state: "idle", off: false, ready: true, change: async () => {} },
  ...more,
});
const atlas = agent("Atlas", { job: "Mail and plans" });
const mila = agent("Mila", { character: 1, job: "Invoices" });
const nilo = agent("Nilo", { character: 5, job: "Travel", off: true });

type Given = Partial<Parameters<typeof Composer>[0]>;
/** The box as a page has it, with what is typed and attached in it. */
function Box({ given, onSend }: { given: Given; onSend: (text: string, files: string[]) => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<FilePart[]>([]);
  return (
    <Composer
      box={box}
      hint="Message Atlas"
      whom={{ agent: atlas }}
      draft={draft}
      onDraft={setDraft}
      files={files}
      onAttach={(more) => setFiles((now) => [...now, ...more])}
      onRemove={(index) => setFiles((now) => now.filter((_, n) => n !== index))}
      onSend={() => {
        const names = files.map(({ filename }) => filename);
        onSend(draft, names);
      }}
      canStop={false}
      blocked={false}
      {...given}
    />
  );
}
async function box(given: Given = {}) {
  const onSend = vi.fn();
  const at = await draw(<Box given={given} onSend={onSend} />);
  const field = at.querySelector("textarea") as HTMLTextAreaElement;
  /** What is attached, and what stands there that can't be. */
  const names = () => [...at.querySelectorAll(".file-name")].map((one) => one.textContent);
  return { at, field, names, onSend };
}
const file = (name: string, size = 1) =>
  Object.defineProperty(new File(["x"], name), "size", { value: size });
const LARGE = 9 * 1024 * 1024;

describe("what goes along", () => {
  /** An event with files, as a drag or the clipboard has them. */
  const giving = (kind: string, more: object) =>
    Object.assign(new Event(kind, { bubbles: true, cancelable: true }), more);
  const held = (kind: string, files: File[], more = {}) => {
    const items = files.map(() => ({ kind: "file" }));
    return giving(kind, { dataTransfer: { types: ["Files"], items, files }, ...more });
  };

  it("files can be dropped anywhere on the window, and the box says how many and for whom", async () => {
    const { at, names } = await box();
    const place = () => at.querySelector(".composer-drop")?.textContent;
    const three = ["a.pdf", "b.xlsx", "c.pdf"].map((name) => file(name));
    await act(async () => void document.body.dispatchEvent(held("dragenter", three)));
    expect(place()).toBe("Drop them hereThree files, for Atlas");
    // Between two parts of the page it is over the window still.
    await act(
      async () =>
        void document.body.dispatchEvent(
          held("dragleave", three, { relatedTarget: document.body }),
        ),
    );
    expect(place()).toBeDefined();
    await act(async () => void document.body.dispatchEvent(held("dragleave", three)));
    expect(place()).toBeUndefined();
    const over = held("dragover", [file("a.pdf")]);
    await act(async () => void document.body.dispatchEvent(over));
    expect(over.defaultPrevented).toBe(true);
    expect(place()).toBe("Drop it hereOne file, for Atlas");
    await act(async () => void document.body.dispatchEvent(held("drop", three)));
    await vi.waitFor(() => expect(names()).toEqual(["a.pdf", "b.xlsx", "c.pdf"]));
    expect(place()).toBeUndefined();
  });

  it("nothing can be dropped where only words go, or nothing does, and words are no file", async () => {
    for (const given of [{ onAttach: undefined }, { blocked: true }]) {
      const { at } = await box(given);
      const over = held("dragover", [file("a.pdf")]);
      await act(async () => void document.body.dispatchEvent(over));
      expect([over.defaultPrevented, at.querySelector(".composer-drop")]).toEqual([false, null]);
    }
    const { at } = await box();
    // Under a window that dims the page nobody would see where they went.
    const dim = document.body.appendChild(document.createElement("div"));
    dim.className = "dim";
    const under = held("dragover", [file("a.pdf")]);
    await act(async () => void document.body.dispatchEvent(under));
    expect([under.defaultPrevented, at.querySelector(".composer-drop")]).toEqual([false, null]);
    dim.remove();
    const words = giving("dragover", {
      dataTransfer: { types: ["text/plain"], items: [], files: [] },
    });
    await act(async () => void document.body.dispatchEvent(words));
    expect([words.defaultPrevented, at.querySelector(".composer-drop")]).toEqual([false, null]);
  });

  it("a picture that is pasted is attached, and cells of a sheet are the words they are", async () => {
    const { at, field, names } = await box();
    const paste = async (types: string[]) => {
      const event = giving("paste", { clipboardData: { types, files: [file("image.png")] } });
      await act(async () => void field.dispatchEvent(event));
      return event.defaultPrevented;
    };
    expect(await paste(["text/plain", "Files"])).toBe(false);
    expect(await paste(["Files"])).toBe(true);
    await vi.waitFor(() => expect(names()).toEqual(["image.png"]));
    expect(at.querySelector("[aria-label=Attached]")?.children).toHaveLength(1);
  });

  it("one that is too large stands where it was picked, moves up with the rest, and stays behind", async () => {
    const { at, names, onSend } = await box();
    const input = at.querySelector("input[type=file]") as HTMLInputElement;
    const picked = [file("a.pdf"), file("b.pdf"), file("film.mov", LARGE), file("c.pdf")];
    Object.defineProperty(input, "files", { value: picked, configurable: true });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await vi.waitFor(() => expect(names()).toEqual(["a.pdf", "b.pdf", "film.mov", "c.pdf"]));
    await press("button", "Remove a.pdf", at);
    expect(names()).toEqual(["b.pdf", "film.mov", "c.pdf"]);
    await press("button", "Send", at);
    expect(onSend).toHaveBeenCalledExactlyOnceWith("", ["b.pdf", "c.pdf"]);
  });

  /** Files that the Mac takes its time over, until each is let go. */
  function slowly() {
    const reads = new Map<string, () => void>();
    const read = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
      this: FileReader,
      blob: Blob,
    ) {
      Object.defineProperty(this, "result", { value: "data:text/plain;base64,eA==" });
      reads.set((blob as File).name, () => this.onload?.({} as ProgressEvent<FileReader>));
    });
    const stop = vi.spyOn(FileReader.prototype, "abort").mockImplementation(function (
      this: FileReader,
    ) {
      this.onabort?.({} as ProgressEvent<FileReader>);
    });
    onTestFinished(() => {
      read.mockRestore();
      stop.mockRestore();
    });
    return (name: string) => act(async () => reads.get(name)?.());
  }

  it("files are there at once, and nothing goes without one that is being read", async () => {
    const comes = slowly();
    const { at, field, names, onSend } = await box();
    const drop = (...files: File[]) =>
      act(async () => {
        window.dispatchEvent(giving("drop", { dataTransfer: { types: ["Files"], files } }));
      });
    await type(field, "Look at these");
    await drop(file("a.pdf"), file("film.mov", LARGE), file("b.pdf"));
    expect(names()).toEqual(["a.pdf", "film.mov", "b.pdf"]);
    expect(at.querySelectorAll(".composer-files > [aria-busy]")).toHaveLength(3);
    await key(field, "Enter");
    await press("button", "Send", at);
    expect(onSend).not.toHaveBeenCalled();
    // Another one comes, is faster, and stands before those that are still read.
    await drop(file("c.pdf"));
    await comes("c.pdf");
    expect(names()).toEqual(["c.pdf", "a.pdf", "film.mov", "b.pdf"]);
    await comes("a.pdf");
    // One that never ends is taken out again, and holds up no other.
    await press("button", "Remove b.pdf", at);
    expect(document.activeElement).toBe(field);
    expect(names()).toEqual(["c.pdf", "a.pdf", "film.mov"]);
    expect(at.querySelector("[aria-busy]")).toBeNull();
    await press("button", "Send", at);
    expect(onSend).toHaveBeenCalledExactlyOnceWith("Look at these", ["c.pdf", "a.pdf"]);
  });

  it("one that is taken out does not come back when the rest are read", async () => {
    const comes = slowly();
    const { at, names } = await box();
    await act(async () => {
      const files = [file("a.pdf"), file("b.pdf")];
      window.dispatchEvent(giving("drop", { dataTransfer: { types: ["Files"], files } }));
    });
    await comes("a.pdf");
    await press("button", "Remove a.pdf", at);
    await comes("b.pdf");
    expect(names()).toEqual(["b.pdf"]);
  });

  it("brings the first that can't go into sight as it comes, among however many", async () => {
    const sees = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    onTestFinished(() => sees.mockRestore());
    const seen = () =>
      sees.mock.contexts.map((one) => (one as Element).querySelector(".file-name")?.textContent);
    const { names } = await box();
    const drop = (...files: File[]) =>
      act(async () => {
        window.dispatchEvent(giving("drop", { dataTransfer: { types: ["Files"], files } }));
      });
    await drop(file("a.pdf"), file("one.mov", LARGE), file("b.pdf"), file("two.mov", LARGE));
    await vi.waitFor(() => expect(names()).toHaveLength(4));
    await vi.waitFor(() => expect(seen()).toEqual(["one.mov"]));
    await drop(file("three.mov", LARGE));
    await vi.waitFor(() => expect(seen()).toEqual(["one.mov", "three.mov"]));
  });

  it("a picture is shown, and one that no page can show is a file", async () => {
    const files: FilePart[] = ["a.jpg", "b.heic"].map((filename) => ({
      ...{ type: "file", filename, mediaType: "image/x", data: "data:image/x;base64,eA==" },
    }));
    const { at, names } = await box({ files });
    const [, second] = at.querySelectorAll("img[alt]:not([alt=''])");
    expect(names()).toEqual([]);
    await act(async () => void second.dispatchEvent(new Event("error")));
    expect(names()).toEqual(["b.heic"]);
    expect(at.querySelector(".file-size")?.textContent).toBe("1 byte");
  });
});

it("stops what runs until there is something to send, and says how long it has run", async () => {
  const onStop = vi.fn();
  const { at, field } = await box({ canStop: true, onStop, time: "2 min" });
  expect(at.querySelector(".composer-time")?.textContent).toBe("2 min");
  await press("button", "Stop", at);
  expect(onStop).toHaveBeenCalledOnce();
  await type(field, "Only EU");
  expect(named("button", "Stop", at)).toBeUndefined();
  expect(named("button", "Send", at)).toBeDefined();
});

it("a press anywhere on it leaves the keyboard with the words, and one in them is the browser's own", async () => {
  const { at, field } = await box();
  const pressed = (on: Element | null) => {
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    on?.dispatchEvent(press);
    return [press.defaultPrevented, document.activeElement === field];
  };
  expect(pressed(field)).toEqual([false, false]);
  for (const part of [".composer-line", ".composer-button", "[aria-label='Attach a file']"]) {
    field.blur();
    expect(pressed(at.querySelector(part)), part).toEqual([true, true]);
  }
});

describe("whom it is for", () => {
  it("another agent can be picked by the picture, only where the page lets one", async () => {
    const onPick = vi.fn();
    const others = [atlas, mila, nilo];
    const { at } = await box({ whom: { agent: atlas, others, onPick } });
    await press("button", "Atlas", at);
    const rows = [...document.querySelectorAll("[role=menuitemradio]")];
    expect(rows.map((row) => [row.textContent, row.getAttribute("aria-checked")])).toEqual([
      ["AtlasMail and plans", "true"],
      ["MilaInvoices", "false"],
      ["NiloTravel, off now", "false"],
    ]);
    await press("menuitemradio", "MilaInvoices");
    expect(onPick).toHaveBeenCalledExactlyOnceWith(mila);
  });

  it("in a chat that has begun it shows who that is, and alone it is a picture", async () => {
    const onLook = vi.fn();
    const chat = await box({ whom: { agent: atlas, others: [atlas, mila], onLook } });
    await press("button", "Atlas", chat.at);
    expect(onLook).toHaveBeenCalledOnce();
    const alone = await box({ whom: { agent: atlas, others: [atlas], onPick: noop } });
    expect(named("button", "Atlas", alone.at)).toBeUndefined();
    expect(alone.at.querySelector(".composer-to img")).not.toBeNull();
  });
});

describe("how high it is", () => {
  /** A page on which the words are this many lines in the box's own row, and over its buttons. */
  function lines(row: number, over: number) {
    const proto = HTMLTextAreaElement.prototype;
    const read = (what: "scrollHeight" | "clientHeight", get: (field: HTMLElement) => number) =>
      vi.spyOn(proto, what, "get").mockImplementation(function (this: HTMLElement) {
        return get(this);
      });
    const isTall = (field: HTMLElement) => !!field.closest("[data-tall]");
    const spies = [
      read("scrollHeight", (field) => (isTall(field) ? over : row) * 22),
      read("clientHeight", (field) => (isTall(field) ? Math.min(over, 9) * 22 : 22)),
    ];
    onTestFinished(() => {
      for (const spy of spies) spy.mockRestore();
    });
  }
  const state = ({ field }: { field: HTMLElement }) => [
    !!field.closest("[data-tall]"),
    field.hasAttribute("data-more"),
  ];

  it.each([
    ["one line stays in the row", 1, 1, [false, false]],
    ["two stand over the buttons, also when they are one there", 2, 1, [true, false]],
    ["as many as fit are all there", 12, 9, [true, false]],
    ["more scroll, and fade", 13, 10, [true, true]],
  ])("%s", async (_, row, over, is) => {
    lines(row, over);
    const all = await box();
    await type(all.field, "Words");
    expect(state(all)).toEqual(is);
    await type(all.field, "");
    expect(state(all)).toEqual([false, false]);
  });

  it.each([
    ["home", 380, "Ask anything"],
    ["home", 640, "What do you need?"],
    ["chat", 380, "Ask anything"],
    ["chat", 440, "What do you need?"],
  ] as const)("on a page like %s, %i wide, its hint is whole", async (kind, w, says) => {
    const plan = planOf({ room: roomOf(w, 640), kind, side: false, box: { h: 64 } });
    const at = await draw(
      <PlanProvider value={plan}>
        <Box given={{ hint: "What do you need?", short: "Ask anything" }} onSend={noop} />
      </PlanProvider>,
    );
    expect(at.querySelector("textarea")?.placeholder).toBe(says);
  });

  it("shows as many lines as the drawings do", () => {
    const most = (kind: "chat" | "home", h: number, files = false) => {
      const plan = planOf({ room: roomOf(1280, h), kind, side: false, box: { h: 56 } });
      return linesIn(plan.writes, files ? 68 : 0);
    };
    expect([most("chat", 820), most("chat", 820, true), most("home", 820, true)]).toEqual([
      12, 9, 13,
    ]);
    // Never fewer than can be written in, never more than leaves a chat to look at.
    expect([most("chat", 480, true), most("home", 480, true), most("chat", 2000)]).toEqual([
      3, 2, 14,
    ]);
  });
});

const opus: Model = { id: "opus", name: "Opus 5.6", efforts: ["low", "high", "xhigh"] };
const haiku: Model = { id: "haiku", name: "Haiku 5.5", efforts: [] };
const fable: Model = { id: "fable", name: "Fable 5.2", efforts: ["low"] };

describe("what a pick is", () => {
  it("is of the models that are there, and else the app's own first", () => {
    const models = [opus, haiku];
    expect(likedOf(models)).toEqual({ now: opus });
    expect(likedOf(models, { model: "haiku", effort: "high" })).toEqual({
      now: haiku,
      model: "haiku",
    });
    expect(likedOf(models, { effort: "xhigh" })).toEqual({ now: opus, effort: "xhigh" });
    // Gone since, so nothing is said of it; not known yet, so the Mac looks.
    expect(likedOf(models, { model: "opus-4", effort: "low" })).toEqual({
      now: opus,
      effort: "low",
    });
    expect(likedOf(undefined, { model: "opus-4" })).toEqual({ model: "opus-4" });
    expect(likedOf([], { model: "opus-4" })).toEqual({ model: "opus-4" });
  });

  it("goes along with a message to their own one, and never with one to our cloud", () => {
    const pick = { work: "mac", model: "opus", effort: "high" } as const;
    expect(seatHeaders({ seat: "claude", ...pick })).toEqual({
      ...{ "x-oryxa-seat": "claude", "x-oryxa-work": "mac" },
      ...{ "x-oryxa-model": "opus", "x-oryxa-effort": "high" },
    });
    expect(seatHeaders({ seat: "codex", work: "cloud" })).toEqual({ "x-oryxa-seat": "codex" });
    expect(seatHeaders({ seat: "cloud", ...pick })).toBeUndefined();
  });

  it("is kept with who answers, also where only that changes", () => {
    window.thisMac = {} as ThisMac;
    onTestFinished(() => void delete window.thisMac);
    keepSeat("p1", "claude", "mac", undefined, { claude: { model: "opus" } });
    keepSeat("p1", "codex", "mac");
    expect([keptLikes("p1"), keptLikes("p2")]).toEqual([{ claude: { model: "opus" } }, {}]);
  });

  it("says the part of the plan that ends first, and one model's only while it answers", () => {
    const at = "2026-12-31T10:00:00Z";
    const use = {
      at,
      session: { used: 38 },
      week: { used: 61 },
      models: [{ name: "Fable", used: 90 }],
    };
    expect(nearestEnd(use, opus)).toMatchObject({ name: "Week", used: 61 });
    expect(nearestEnd(use, fable)).toMatchObject({ name: "Week, Fable", used: 90 });
    expect(nearestEnd({ at }, opus)).toBeUndefined();
    expect(nearestEnd(undefined)).toBeUndefined();
  });

  it("says when a plan starts again in words that go on from there", () => {
    const now = new Date(2026, 11, 31, 10, 0).getTime();
    const at = (...date: [number, number, number, number]) =>
      startsAgain(new Date(...date, 10).toISOString(), now);
    expect(at(2026, 11, 31, 15)).toBe("at 15:10");
    expect(at(2027, 0, 4, 9)).toBe("on Monday at 09:10");
    expect(at(2027, 0, 9, 9)).toBe("on 9 Jan 2027 at 09:10");
    expect([startsAgain(undefined, now), startsAgain("soon", now)]).toEqual([null, null]);
  });
});

type Now = { seat: Seat; work: Work; likes: Likes };
/** The pick as a page keeps it: `now` has it for the test. */
function Seats(props: { now: Now; onLend: (until?: string) => void; onPage?: boolean }) {
  const { now, onLend, onPage } = props;
  const [shown, set] = useState(now);
  const keep = (next: Partial<Now>) => set({ ...Object.assign(now, next) });
  useOwnApps();
  return (
    <SeatPicker
      {...{ mac: window.thisMac as ThisMac, ...shown, onLend }}
      onPick={(seat, work) => keep({ seat, work })}
      onLike={(app, like) => keep({ likes: { ...now.likes, [app]: like } })}
      onPage={onPage}
    />
  );
}

describe("who answers", () => {
  type Mac = Omit<Partial<ThisMac>, "check"> & {
    claude?: object;
    onPage?: boolean;
    likes?: Likes;
  };
  /** The pick as a page keeps it, on such a Mac. */
  async function seats({ claude = { status: "ready" }, onPage, likes = {}, ...mac }: Mac = {}) {
    const check = async (app: string) => (app === "claude" ? claude : { status: "not_installed" });
    window.thisMac = { check, browser: {}, ...mac } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);
    const now: Now = { seat: "claude", work: "mac", likes };
    const onLend = vi.fn();
    const at = await draw(
      <SessionProvider value={{ person: { id: "p1" } } as never}>
        <Seats now={now} onLend={onLend} onPage={onPage} />
      </SessionProvider>,
    );
    const pill = () => at.querySelector(".composer-seat");
    const models = () =>
      [...document.querySelectorAll(".seat-model")].map((one) => one.textContent);
    return { at, now, onLend, pill, models };
  }
  const at = "2026-12-31T10:00:00Z";

  const tile = (page: HTMLElement) =>
    [...page.querySelectorAll(".tile .cut")].map((el) => el.textContent);

  it("on the agent's page it says in its button how that one answers", async () => {
    const { at: page } = await seats({ models: async () => [opus, haiku], onPage: true });
    expect(tile(page)).toEqual(["Opus 5.6", "Picks its effort, this Mac"]);
    await openSeats(page, "Claude, Opus 5.6, on this Mac");
    await press("radio", "High");
    expect(tile(page)).toEqual(["Opus 5.6", "High effort, this Mac"]);
    await press("radio", "Haiku 5.5");
    await press("radio", "Cloud", document.querySelector(".seat-work") as HTMLElement);
    expect(tile(page)).toEqual(["Haiku 5.5", "Works in the cloud"]);
    await press("radio", "Cloud");
    expect(tile(page)).toEqual(["Our cloud", "We pick the model"]);
  });

  it("there an app before 0.7.0, which does not say its models, has where it works", async () => {
    expect(tile((await seats({ onPage: true })).at)).toEqual(["Claude", "Works on this Mac"]);
  });

  it("has the model, how long it thinks, where it works and what is used of the plan", async () => {
    const {
      at: page,
      now,
      pill,
      models,
    } = await seats({
      models: async () => [opus, haiku, fable],
      usage: async () => ({ at, week: { used: 61 }, models: [{ name: "Fable", used: 72 }] }),
    });
    expect(pill()?.textContent).toBe("Opus 5.6");
    await openSeats(page, "Claude, Opus 5.6, on this Mac");
    expect(models()).toEqual(["Opus 5.6", "Haiku 5.5", "Fable 5.2"]);
    const effort = () => document.querySelector(".seat-effort")?.textContent;
    expect(effort()).toBe("EffortIt decides");
    expect(document.querySelector(".seat-used")?.textContent).toBe("Week 61% used");
    await press("radio", "Extra high");
    expect(effort()).toBe("EffortExtra high");
    expect(document.querySelectorAll(".seat-step[data-on]")).toHaveLength(3);
    expect(pill()?.getAttribute("aria-label")).toBe(
      "Who answers: Claude, Opus 5.6, Extra high effort, on this Mac",
    );
    await press("radio", "Fable 5.2");
    expect(document.querySelector(".seat-used")?.textContent).toBe("Week, Fable 72% used");
    // It has no such effort, and one has none at all.
    expect(effort()).toBe("EffortIt decides");
    await press("radio", "Haiku 5.5");
    expect(effort()).toBeUndefined();
    await press("radio", "Opus 5.6");
    await press("radio", "Auto");
    expect(now.likes).toEqual({ claude: { model: "opus", effort: undefined } });
  });

  it("a Mac app that says nothing of all that leaves it out", async () => {
    const { at: page, pill } = await seats({ browser: undefined });
    expect(pill()?.textContent).toBe("Claude");
    await openSeats(page, "Claude");
    const dialog = named("dialog", "Who answers");
    expect(dialog?.textContent).toBe("ClaudeCodexCloud");
  });

  it("one that fails to say it, or has only its default, leaves it out too", async () => {
    const no = async () => {
      throw new Error("it does not start");
    };
    const broken = await seats({ models: no, usage: no });
    expect(broken.pill()?.textContent).toBe("Claude");
    await openSeats(broken.at, "Claude, on this Mac");
    expect(seatSays()).toBe("It does not say which models it has. It takes its usual one.");
    const only = await seats({
      models: async () => [{ id: "default", name: "Default (recommended)", efforts: [] }],
      usage: async () => null,
    });
    expect(only.pill()?.textContent).toBe("Claude");
  });

  it("says that the models are still coming, and keeps their room and that of the plan", async () => {
    const say: Partial<{ models(all: readonly Model[]): void; plan(use: PlanUse | null): void }> =
      {};
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, name: `M${i}`, efforts: [] }));
    const { at: page, models } = await seats({
      likes: { claude: { model: "m8" } },
      models: () => new Promise((done) => Object.assign(say, { models: done })),
      usage: () => new Promise((done) => Object.assign(say, { plan: done })),
    });
    await openSeats(page, "Claude, on this Mac");
    const coming = () => document.querySelector(".seat-late [role=status]")?.textContent;
    const plan = () => document.querySelector(".seat-used");
    expect([coming(), plan()?.textContent]).toEqual(["Looking for its models", ""]);
    await act(async () => say.models?.(many));
    expect(coming()).toBeUndefined();
    // As many rows as were kept, the picked one among them, and the rest under More.
    expect(models()).toEqual(["M0", "M1", "M8", "More"]);
    await act(async () => say.plan?.(null));
    expect(plan()?.textContent).toBe("");
    await pickSeat(page, "Claude, M8, on this Mac", "Cloud");
    await press("radio", "Claude");
    // Known by now, they have the room that they need, and a plan that it does not say has none.
    expect(document.querySelector(".seat-late")).toBeNull();
    expect(plan()).toBeNull();
  });

  it("what came too late for its room waits until the menu opens again", async () => {
    let plan: PlanUse | null = null;
    const { at: page } = await seats({ models: async () => [opus], usage: async () => plan });
    const used = () => document.querySelector(".seat-used")?.textContent;
    await openSeats(page, "Claude, Opus 5.6, on this Mac");
    await pickSeat(page, "Claude, Opus 5.6, on this Mac", "Our cloud");
    plan = { at, week: { used: 61 } };
    await press("radio", "Claude");
    expect(used()).toBeUndefined();
    await press("radio", "Cloud");
    await press("radio", "Claude");
    expect(used()).toBe("Week 61% used");
  });

  it("a long list shows its first, the picked one, and the rest under More", async () => {
    const many = Array.from({ length: 15 }, (_, i) => ({
      id: `m${i}`,
      name: `M${i}`,
      efforts: [],
    }));
    const { at: page, now, models } = await seats({ models: async () => many });
    await openSeats(page, "Claude, M0, on this Mac");
    expect(models()).toEqual(["M0", "M1", "M2", "M3", "More"]);
    await press("button", "More");
    expect(models()).toHaveLength(15);
    await press("radio", "M9");
    expect(now.likes.claude?.model).toBe("m9");
    await press("button", "Who answers: Claude, M9, on this Mac", page);
    await openSeats(page, "Claude, M9, on this Mac");
    expect(models()).toEqual(["M0", "M1", "M2", "M3", "M9", "More"]);
  });

  it("a plan that is used up says until when, and our cloud goes on for that time alone", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 31, 10, 0), toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const until = new Date(2026, 11, 31, 15, 10).toISOString();
    const {
      at: page,
      onLend,
      pill,
    } = await seats({
      claude: { status: "limit", until },
      models: async () => [opus],
    });
    expect(pill()?.textContent).toBe("Opus 5.6");
    await openSeats(page, "Claude, Opus 5.6, on this Mac");
    expect(seatSays()).toBe("Your Claude plan is used up. It starts again at 15:10.");
    await press("button", "Go on in our cloud");
    expect(onLend).toHaveBeenCalledExactlyOnceWith(until);
    expect(named("dialog", "Who answers")).toBeUndefined();
  });

  it("our cloud says that it never takes over", async () => {
    const { at: page, now, pill } = await seats();
    await pickSeat(page, "Claude, on this Mac", "Our cloud");
    expect(now.seat).toBe("cloud");
    expect(pill()?.getAttribute("aria-label")).toBe("Who answers: Our cloud");
    expect(seatSays()).toMatch(/never takes over by itself/);
  });
});

describe("a new chat", () => {
  const drawn = async (one: AgentView, mate?: string) => {
    const [onPick, onBegin] = [vi.fn(), vi.fn()];
    const others = [atlas, mila, nilo];
    const at = await draw(
      <NewChat
        box={{ current: null }}
        whom={{ agent: one, others, onPick }}
        {...{ mate, onBegin }}
      />,
    );
    const words = (what: string) => [...at.querySelectorAll(what)].map((el) => el.textContent);
    return { at, onPick, onBegin, words };
  };

  it("asks what the one it is with should do, with ways to begin that are not sent yet", async () => {
    const { at, onPick, onBegin, words } = await drawn(atlas, "Asha");
    expect(words("h1, p")).toEqual(["What should Atlas do?", "Mail, plans and anything else"]);
    expect(words(".new-chat-ways button")).toEqual([
      "Plan my day",
      "Find time with Asha",
      "Sort my inbox",
    ]);
    await press("button", "Find time with Asha", at);
    expect(onBegin).toHaveBeenCalledExactlyOnceWith("Find time with Asha");
    await press("button", "Atlas, Mail and plans", at);
    expect(onPick).not.toHaveBeenCalled();
    await press("button", "Mila, Invoices", at);
    expect(onPick).toHaveBeenCalledExactlyOnceWith(mila);
  });

  it("says only what is known: no teammate, no job, an agent with no name, one that is off", async () => {
    expect((await drawn(atlas)).words("button")).toContain("Plan my week");
    const bare = agent("New agent", { named: false });
    expect((await drawn(bare)).words("h1, p")).toEqual(["What should your new agent do?"]);
    expect((await drawn(nilo)).words("p")).toEqual(["Travel. It is off now"]);
  });
});

it("what was sent has its files over it, and is cut with a way to the rest once it is long", async () => {
  const high = vi.spyOn(HTMLParagraphElement.prototype, "scrollHeight", "get");
  let measure = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(told: () => void) {
        measure = () => act(told);
      }
      observe() {}
      disconnect() {}
    },
  );
  onTestFinished(() => {
    high.mockRestore();
    vi.unstubAllGlobals();
  });
  high.mockReturnValue(9 * 22);
  const short = await draw(<MineWords text="Nine lines" />);
  // Each one asked for its height as it comes would have a long chat stand still.
  expect(high).not.toHaveBeenCalled();
  measure();
  expect(short.textContent).toBe("Nine lines");
  high.mockReturnValue(10 * 22);
  const at = await draw(<MineWords text="Ten lines" />);
  measure();
  expect(at.querySelector("[data-cut]")).not.toBeNull();
  await press("button", "Show all", at);
  expect(at.querySelector("[data-cut]")).toBeNull();
  await press("button", "Show less", at);
  expect(at.querySelector("[data-cut]")).not.toBeNull();
  const files = [{ filename: "a.pdf", size: 1.2 * 1024 * 1024 }, { filename: "b.xlsx" }];
  const sent = await draw(<MineFiles files={files} />);
  expect(sent.textContent).toBe("a.pdf1.2 MBb.xlsx");
});
