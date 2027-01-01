// The stand itself: a wrong world or a wrong measure would send everybody the wrong way.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createStreamChecker } from "eve/events";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import * as chats from "./chats.ts";
import { compare } from "./compare.ts";
import type { Line } from "./events.ts";
import { SCREENS } from "./screens.ts";
import { answer, MILA, usual, world } from "./world.ts";

const isChat = (one: unknown): one is Line[] => Array.isArray(one) && !!one[0]?.facts;
/** What eve's own rules for a session say against these lines. */
const against = (lines: readonly Line[]) => {
  const rules = createStreamChecker();
  return lines.flatMap((line, i) => rules.check(line, i).map(({ message }) => message));
};

describe("the sample chats", () => {
  it.each(Object.entries(chats).filter(([, lines]) => isChat(lines)))(
    "%s is one that eve could have written",
    (_, lines) => expect(against(lines as Line[])).toEqual([]),
  );

  it("go on by eve's rules once something is said there", () => {
    const hub = world();
    answer(hub, "POST", "session/s-main", { message: "Move lunch." });
    const main = hub.chats.find(({ main }) => main)?.lines ?? [];
    expect(main.length).toBeGreaterThan(chats.talk.length);
    expect(against(main)).toEqual([]);
  });
});

describe("the screens", () => {
  it("are those that were drawn", () => {
    const drawn = readdirSync(join(import.meta.dirname, "../../docs/redesign/pictures"))
      .filter((file) => file.endsWith("-dark.webp"))
      .map((file) => file.replace("-dark.webp", "").replaceAll("-", ""));
    // One drawing can show two: a mail in a window and on a phone.
    const names = Object.entries(SCREENS).map(([name, { drawn = name }]) => drawn.toLowerCase());
    expect([...new Set(names)].sort()).toEqual(drawn.sort());
  });

  it("open chats that their world has", () => {
    for (const [name, { path, world: over }] of Object.entries(SCREENS)) {
      const [, id] = /^\/chat\/(.*)$/.exec(path) ?? [];
      if (!id) continue;
      expect(answer(world(over), "GET", `hub/conversations/${id}`).status, name).toBe(200);
    }
  });
});

describe("the stand-in hub", () => {
  it("keeps what is changed in one world out of every other", () => {
    const hub = world();
    answer(hub, "PATCH", `hub/agents/${MILA}`, { name: "Mira" });
    expect(answer(hub, "POST", "hub/inbox/i1", { optionId: "approve" }).body).toEqual({
      status: "ok",
    });
    expect(answer(hub, "GET", "hub/frame").body).toMatchObject({ inboxCount: 1 });
    expect(hub.agents.map(({ name }) => name)).toContain("Mira");
    expect(usual.agents.map(({ name }) => name)).not.toContain("Mira");
    expect(answer(world(), "GET", "hub/frame").body).toMatchObject({ inboxCount: 2 });
  });

  it("tells nobody anything who is not signed in, and names what it can't answer", () => {
    expect(answer(world({ me: null }), "GET", "hub/frame").status).toBe(401);
    expect(answer(world(), "GET", "hub/nothing").body).toMatchObject({ code: "not_found" });
  });
});

describe("the difference", () => {
  const grey = (paint?: (x: number, y: number) => boolean) => {
    const picture = new PNG({ width: 100, height: 50 });
    for (let i = 0; i < 5000; i++)
      picture.data.set(
        paint?.(i % 100, Math.floor(i / 100)) ? [41, 41, 44, 255] : [28, 28, 30, 255],
        i * 4,
      );
    return PNG.sync.write(picture);
  };

  it("is none between two that are the same", () => {
    expect(compare(grey(), grey())).toMatchObject({ percent: 0, boxes: [] });
  });

  it("finds a box that is only a little lighter, as the dark look's are, and where it is", () => {
    const { percent, boxes } = compare(
      grey((x, y) => x >= 16 && x < 32 && y >= 8 && y < 24),
      grey(),
    );
    expect(percent).toBeCloseTo((256 / 5000) * 100);
    expect(boxes).toEqual([{ x: 16, y: 8, width: 16, height: 16, pixels: 256 }]);
  });

  it("refuses two of different sizes", () => {
    const small = PNG.sync.write(new PNG({ width: 10, height: 10 }));
    expect(() => compare(small, grey())).toThrow("ours is 10x10, the drawn one 100x50");
  });
});
