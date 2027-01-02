// @vitest-environment happy-dom
// Settings → Skills: ours are put in with a press, a person's own copy is asked about before it goes, and a
// hub that has no skills yet has no such page.
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Skills } from "./data/skills.ts";
import type { MacSkill } from "./data/this-mac.ts";
import { SkillsPage } from "./pages/settings/skills.tsx";
import { SettingsView } from "./pages/settings.tsx";
import {
  draw,
  named,
  noop,
  notAvailable,
  press,
  ready,
  settled,
  unreachable,
} from "./test-kit.tsx";

const weekly = {
  name: "weekly-report",
  description: "Writes the report of your week. Use it when the person asks for one.",
};
const voice = { name: "brand-voice", description: "How we write", hash: "a" };
const none: Skills = { ours: [{ ...weekly, installed: false }], own: [] };
const some: Skills = { ours: [{ ...weekly, installed: true }], own: [] };

const calls: string[] = [];
let answer: () => Response;
beforeEach(() => {
  calls.length = 0;
  answer = () => Response.json(some);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url} ${init?.body ?? ""}`.trim());
    return answer();
  });
});

function Held({ first }: { first: Skills }) {
  const [skills, setSkills] = useState(first);
  return <SkillsPage load={ready(skills)} retry={noop} onChange={setSkills} />;
}
const question = () => document.querySelector<HTMLElement>("[role=alertdialog]");

describe("the Skills page", () => {
  it("puts one of ours in and takes it out again, and says what that means", async () => {
    const at = await draw(<Held first={none} />);
    expect(at.textContent).toContain("Weekly report");
    expect(at.textContent).toContain("Writes the report of your week.");
    // When to use it is for the agent to read.
    expect(at.textContent).not.toContain("Use it when");
    await press("button", "Install Weekly report", at);
    await settled();
    expect(calls).toEqual(["PUT /eve/v1/hub/skills/weekly-report {}"]);
    expect(at.textContent).toContain("Weekly report is installed. Ask any of your agents for it.");
    expect(named("button", "Install Weekly report", at)).toBeUndefined();

    answer = () => Response.json(none);
    await press("button", "Remove Weekly report", at);
    await settled();
    // Nothing is lost with one of ours, so it is not asked about.
    expect(question()).toBeNull();
    expect(calls[1]).toBe("DELETE /eve/v1/hub/skills/weekly-report");
    expect(named("button", "Install Weekly report", at)).toBeDefined();
  });

  it("asks before a copy of their own goes", async () => {
    answer = () => Response.json(none);
    const at = await draw(<Held first={{ ...none, own: [voice] }} />);
    await press("button", "Remove Brand voice", at);
    await settled();
    expect(question()?.textContent).toContain("Remove brand-voice from the hub?");
    await press("button", "Keep it", question() as HTMLElement);
    await settled();
    expect(calls).toEqual([]);
    await press("button", "Remove Brand voice", at);
    await settled();
    await press("button", "Remove", question() as HTMLElement);
    await settled();
    expect(calls).toEqual(["DELETE /eve/v1/hub/skills/brand-voice"]);
    expect(at.textContent).not.toContain("Your own, in the hub");
  });

  it("offers none of ours where their own has the name", async () => {
    const own = [{ ...voice, name: "weekly-report" }];
    const at = await draw(<Held first={{ ...none, own }} />);
    expect(at.textContent).toContain("You use your own");
    expect(named("button", "Install Weekly report", at)).toBeUndefined();
  });

  it("says why when it did not work, and leaves all as it was", async () => {
    const at = await draw(<Held first={none} />);
    answer = () => Response.json({ ok: false, code: "too_many_skills" }, { status: 409 });
    await press("button", "Install Weekly report", at);
    await settled();
    expect(at.querySelector("[role=alert]")?.textContent).toContain("Remove one first.");
    answer = () => new Response("", { status: 502 });
    await press("button", "Install Weekly report", at);
    await settled();
    expect(at.querySelector("[role=alert]")?.textContent).toContain("Could not reach the hub.");
    expect(named("button", "Install Weekly report", at)).toBeDefined();
  });

  describe("in the Mac app", () => {
    const files = [{ path: "SKILL.md", text: "Steps" }];
    const mac = (found: readonly MacSkill[], copied: typeof files | null = files) => {
      const copySkill = vi.fn(async () => copied);
      const skills = vi.fn(async (_names: readonly string[]) => found);
      vi.stubGlobal("thisMac", { skills, copySkill });
      return { copySkill, skills };
    };
    const own = { name: "brand-voice", description: "How we write", from: "Codex" };

    it("copies one of theirs once the Mac handed it over, and says that it is in the hub", async () => {
      const { copySkill, skills } = mac([own]);
      const at = await draw(<Held first={none} />);
      expect(at.textContent).toContain("from Codex");
      answer = () => Response.json({ ...none, own: [voice] });
      skills.mockResolvedValue([{ ...own, hash: "a" }]);
      await press("button", "Copy brand-voice to the hub", at);
      await settled();
      expect(copySkill).toHaveBeenCalledExactlyOnceWith("brand-voice");
      expect(calls).toEqual([`PUT /eve/v1/hub/skills/brand-voice ${JSON.stringify({ files })}`]);
      // It asks for the hash of what is in the hub, and of nothing else.
      expect(skills.mock.calls).toEqual([[[]], [["brand-voice"]]]);
      expect(at.textContent).toContain("In the hub");
      expect(named("button", "Copy brand-voice to the hub", at)).toBeUndefined();
    });

    it("says in its own row that the hub could not be reached", async () => {
      mac([own, { ...own, name: "release-notes" }]);
      const at = await draw(<Held first={none} />);
      answer = () => new Response(null, { status: 503 });
      await press("button", "Copy brand-voice to the hub", at);
      await settled();
      const row = at.querySelector("[role=alert]")?.closest(".set-row");
      expect(row?.textContent).toContain("brand-voice");
      expect(row?.textContent).toContain("Could not reach the hub. Try again.");
    });

    it("sends nothing when they say no there", async () => {
      mac([own], null);
      const at = await draw(<Held first={none} />);
      await press("button", "Copy brand-voice to the hub", at);
      await settled();
      expect(calls).toEqual([]);
      expect(at.querySelector("[role=alert]")).toBeNull();
      expect(named("button", "Copy brand-voice to the hub", at)).toBeDefined();
    });

    it("offers one again that is another by now", async () => {
      mac([{ ...own, hash: "b" }]);
      const at = await draw(<Held first={{ ...none, own: [voice] }} />);
      expect(named("button", "Copy brand-voice again", at)).toBeDefined();
    });

    it("says where they would come from when there are none, and an older app shows no such block", async () => {
      mac([]);
      expect((await draw(<Held first={none} />)).textContent).toContain("None yet");
      vi.stubGlobal("thisMac", {});
      expect((await draw(<Held first={none} />)).textContent).not.toContain("On this Mac");
    });
  });

  it("is in Settings only where the hub has skills", async () => {
    const view = (skills: Parameters<typeof SettingsView>[0]["skills"]) => (
      <SettingsView
        load={unreachable}
        retry={noop}
        skills={skills}
        tab="skills"
        onSignOut={noop}
        onExport={noop}
      />
    );
    await draw(view(notAvailable));
    expect(named("tab", "Skills")).toBeUndefined();
    await draw(view(ready(none)));
    expect(named("tab", "Skills")?.getAttribute("aria-selected")).toBe("true");
  });
});
