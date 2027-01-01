// @vitest-environment happy-dom
// The two looks: which one shows, and that both can be read. Colours are read from tokens.css itself.
import { readdirSync, readFileSync } from "node:fs";
import { act, Fragment } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Appearance, ThisMac } from "./data/this-mac.ts";
import { followLook, forgetLook, lookOf, pickLook, shownLook, useLook } from "./look.ts";
import { inside, keepsNothing } from "./test-kit.tsx";

const css = readFileSync("src/styles/tokens.css", "utf8");

/** The variables of the rules whose selector has this in it, the later ones over the earlier. */
function block(selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  const from = css.indexOf(`\n${selector}`);
  if (from < 0) throw new Error(`no ${selector}`);
  const body = css.slice(css.indexOf("{", from), css.indexOf("\n}", from));
  for (const [, name, value] of body.matchAll(/--([\w-]+): ([^;]+);/g)) found[name] = value;
  return found;
}
const dark = block(":root {");
const looks = {
  dark,
  light: { ...dark, ...block(':root[data-look="light"],') },
};

type Color = [number, number, number, number];
const color = (value: string): Color => {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(value);
  if (!hex) throw new Error(`not a colour: ${value}`);
  const part = (at: number) => Number.parseInt(hex[1].slice(at, at + 2), 16);
  return [part(0), part(2), part(4), hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1];
};
/** One colour as it looks on another that lets nothing through. */
const over = ([r, g, b, a]: Color, on: Color): Color => [
  r * a + on[0] * (1 - a),
  g * a + on[1] * (1 - a),
  b * a + on[2] * (1 - a),
  1,
];
const light = ([r, g, b]: Color) => {
  const [x, y, z] = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
};
const ratio = (a: Color, b: Color) => {
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

describe.each(Object.entries(looks))("what is %s", (_, look) => {
  const of = (name: string) => color(look[name]);

  it.each(["page", "raised", "well", "me", "frost-solid"])("can be read on --%s", (ground) => {
    expect(ratio(of("ink"), of(ground))).toBeGreaterThanOrEqual(7);
    for (const quiet of ["soft", "mute", "bad"])
      expect(ratio(of(quiet), of(ground)), quiet).toBeGreaterThanOrEqual(4.5);
  });

  it("can be read on what is frosted, whatever is behind it", () => {
    for (const behind of [of("page"), of("raised")]) {
      expect(ratio(of("ink"), over(of("pop"), behind))).toBeGreaterThanOrEqual(7);
      expect(ratio(of("mute"), over(of("pop"), behind))).toBeGreaterThanOrEqual(4.5);
    }
    for (const ink of ["fink", "fmute"])
      expect(ratio(of(ink), of("frost-solid")), ink).toBeGreaterThanOrEqual(4.5);
  });

  it("has frost without a colour of its own, and most of what is behind it", () => {
    for (const name of ["frost", "frost-solid", "tabring", "tabcover", "veil"]) {
      const [r, g, b] = of(name);
      expect(Math.max(r, g, b) - Math.min(r, g, b), name).toBe(0);
    }
    expect(of("frost")[3]).toBeLessThanOrEqual(0.51);
  });

  // What the Mac makes of a black and a white window behind ours (`vibrancy` in desktop/src/main.ts), measured.
  it("can be read on the Mac's frost, whatever is behind the window", () => {
    for (const behind of look === dark ? ["#1d1d1c", "#7b7b7a"] : ["#90908f", "#e9e9e8"]) {
      const ground = over(of("frost"), color(behind));
      for (const ink of ["fink", "fmute"])
        for (const on of [ground, over(of("fon"), ground)])
          expect(ratio(of(ink), on), `${ink} over ${behind}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("can be read on the button to press, and on a row that is picked", () => {
    expect(ratio(of("btnink"), of("btn"))).toBeGreaterThanOrEqual(7);
    expect(ratio(of("ink"), over(of("on"), of("page")))).toBeGreaterThanOrEqual(7);
    // Not --mute, which has 4.4 there in light.
    expect(ratio(of("soft"), over(of("on"), of("page")))).toBeGreaterThanOrEqual(4.5);
  });

  it("shows where the keyboard is, and what is dashed", () => {
    for (const ground of ["page", "raised", "well", "frost-solid"])
      expect(ratio(of("focus"), of(ground)), ground).toBeGreaterThanOrEqual(3);
    for (const ground of ["page", "raised"])
      expect(ratio(of("mute"), of(ground))).toBeGreaterThanOrEqual(3);
  });

  it("shows each of a chart's four colours", () => {
    for (const mark of ["ink", "off", "series-3", "series-4"])
      expect(ratio(of(mark), of("raised")), mark).toBeGreaterThanOrEqual(3);
  });
});

it("the window behind another can still be read", () => {
  for (const [selector, look] of [
    [":root[data-behind] {", looks.dark],
    [':root[data-behind][data-look="light"]', looks.light],
  ] as const)
    for (const ink of ["fink", "fmute"])
      expect(
        ratio(color(block(selector)[ink]), color(look["frost-solid"])),
        ink,
      ).toBeGreaterThanOrEqual(4.5);
});

it("light says every colour that dark does", () => {
  expect(Object.keys(block(':root[data-look="light"],'))).toEqual(Object.keys(dark));
});

const sheets = readdirSync("src/styles").filter((name) => name !== "tokens.css");
it.each(sheets)("%s names colours and writes none out", (file) => {
  const lines = readFileSync(`src/styles/${file}`, "utf8").split("\n");
  // A mask has no colour, only what it lets through.
  const own = lines.filter((line) => !/mask/.test(line));
  expect(own.filter((line) => /#[0-9a-f]{3,8}\b|rgba?\(/i.test(line))).toEqual([]);
});

it("a variable that isn't handed down is nobody else's name too", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(css|tsx?)$/.test(name) && !/\.test\./.test(name))
    .map((name) => readFileSync(`src/${name}`, "utf8"));
  const kept = files.flatMap((text) =>
    [...text.matchAll(/@property (--[\w-]+) \{[^}]*inherits: false/g)].map(([, name]) => name),
  );
  expect(kept).not.toEqual([]);
  // `--size` of the tabs took the letter out of every face, which gives its own to what is in it.
  // What a hand sets as one scrolls counts as one, wherever it does.
  const set = (name: string) => [
    ...files.flatMap((text) => text.match(new RegExp(`${name}"?: (?!inherit)`, "g")) ?? []),
    ...new Set(files.flatMap((text) => text.match(`setProperty\\("${name}"`)?.[0] ?? [])),
  ];
  for (const name of kept) expect(set(name), name).toHaveLength(1);
});

/** A Mac that is light or dark, and an app on it that can follow a pick. */
function mac({ light = false, follows = true }) {
  const media = Object.assign(new EventTarget(), { matches: light });
  vi.stubGlobal("matchMedia", () => media);
  const told: Appearance[] = [];
  const setLook = async (look: Appearance) => void told.push(look);
  window.thisMac = (follows ? { setLook } : {}) as unknown as ThisMac;
  return {
    told,
    turns(to: "light" | "dark") {
      media.matches = to === "light";
      media.dispatchEvent(new Event("change"));
    },
  };
}
const shown = () => document.documentElement.dataset.look;
const start = () => onTestFinished(followLook());

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.look;
  return () => {
    forgetLook();
    window.thisMac = undefined;
    vi.unstubAllGlobals();
  };
});

describe("which look it is", () => {
  it("goes with the Mac until the person picks, also while the app is open", () => {
    const at = mac({ light: true });
    start();
    expect(shown()).toBe("light");
    expect(at.told).toEqual(["mac"]);
    at.turns("dark");
    expect(shown()).toBe("dark");
  });

  it("stays with what was picked, whatever the Mac does, and after the app was closed", () => {
    const at = mac({ light: false });
    start();
    pickLook("p1", "light");
    expect(at.told).toEqual(["mac", "light"]);
    at.turns("light");
    at.turns("dark");
    expect(shown()).toBe("light");
    start();
    expect(shown()).toBe("light");
    expect(at.told.at(-1)).toBe("light");
  });

  it("is always dark in an app that can't follow, and offers nothing", async () => {
    localStorage.setItem("oryxa.look", JSON.stringify({ person: "p1", look: "light" }));
    mac({ light: true, follows: false });
    start();
    expect(shownLook()).toBe("dark");
    expect(shown()).toBe("dark");
    expect((await inside(Fragment, () => useLook("p1")))().pick).toBeUndefined();
  });

  it("is told to Settings, and one that was picked there counts at once", async () => {
    mac({ light: false });
    start();
    const now = await inside(Fragment, () => useLook("p1"));
    expect(now().look).toBe("mac");
    await act(async () => now().pick?.("light"));
    expect(now().look).toBe("light");
    expect(shown()).toBe("light");
  });

  it("is of one person: the next one to sign in starts with the Mac's", () => {
    mac({ light: false });
    start();
    pickLook("p1", "light");
    lookOf("p1");
    expect(shown()).toBe("light");
    lookOf("p2");
    expect(shown()).toBe("dark");
    expect(localStorage.getItem("oryxa.look")).toBeNull();
  });

  it("comes from the other window too", () => {
    mac({ light: false });
    start();
    localStorage.setItem("oryxa.look", JSON.stringify({ person: "p1", look: "light" }));
    dispatchEvent(new StorageEvent("storage", { key: "oryxa.look" }));
    expect(shown()).toBe("light");
  });

  it("counts until the page goes where the browser keeps nothing", () => {
    keepsNothing();
    mac({ light: false });
    start();
    pickLook("p1", "light");
    expect(shown()).toBe("light");
  });

  it.each(["", "null", "{}", '{"look":"blue"}', "no json"])(
    "is the Mac's when %j is kept",
    (kept) => {
      localStorage.setItem("oryxa.look", kept);
      mac({ light: true });
      start();
      expect(shown()).toBe("light");
    },
  );

  it("is there before anything is drawn: the page's own script says the same", () => {
    const page = readFileSync("index.html", "utf8");
    const script = /<script id="look">([\s\S]*?)<\/script>/.exec(page)?.[1] ?? "";
    document.head.innerHTML = `<meta name="color-scheme" content="dark">`;
    for (const follows of [true, false])
      for (const isLight of [true, false])
        for (const kept of ["null", '{"look":"light"}', '{"look":"dark"}', '{"look":"mac"}', "{"]) {
          delete document.documentElement.dataset.look;
          localStorage.setItem("oryxa.look", kept);
          mac({ light: isLight, follows });
          new Function(script)();
          const first = shown() ?? "dark";
          followLook()();
          expect(first, `${follows} ${isLight} ${kept}`).toBe(shown());
        }
  });
});
