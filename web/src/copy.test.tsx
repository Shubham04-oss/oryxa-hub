// @vitest-environment happy-dom
// Code in a reply: what each word is, and the button that copies it.
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { CopyButton } from "./copy.tsx";
import { AgentText } from "./markdown.tsx";
import { Toasts } from "./parts/toast.tsx";
import { draw, press } from "./test-kit.tsx";

const writeText = vi.fn(async (_: string) => {});
beforeEach(() => {
  writeText.mockClear();
  const spied = vi.spyOn(navigator, "clipboard", "get");
  spied.mockReturnValue({ writeText } as unknown as Clipboard);
  onTestFinished(() => spied.mockRestore());
});

const CODE = 'const name = "Juno"; // 1 < 2\nsend(name);';

it("is coloured by what each word is, and copied as it was written", async () => {
  const page = await draw(<AgentText text={`Here:\n\n\`\`\`js\n${CODE}\n\`\`\``} />);
  const kinds = [...page.querySelectorAll("pre [class^=hljs-]")].map((el) => el.textContent);
  expect(kinds).toEqual(expect.arrayContaining(["const", '"Juno"', "// 1 < 2"]));
  await press("button", "Copy the code");
  expect(writeText).toHaveBeenCalledWith(CODE);
  expect(page.querySelector(".copy")?.hasAttribute("data-done")).toBe(true);
});

it("has no colours where nobody said which language, or said one that is unknown", async () => {
  const page = await draw(<AgentText text={"```\nconst a\n```\n\n```klingon\nconst a\n```"} />);
  expect(page.querySelectorAll("pre")).toHaveLength(2);
  expect(page.querySelectorAll("pre [class^=hljs-]")).toHaveLength(0);
});

it("gives words with their form to who takes it, and nothing that is only ours", async () => {
  const write = vi.fn(async (_: unknown[]) => {});
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue({ write } as unknown as Clipboard);
  const Item = class {
    constructor(readonly of: Record<string, Blob>) {}
  };
  vi.stubGlobal("ClipboardItem", Item);
  onTestFinished(() => void vi.unstubAllGlobals());
  const page = await draw(
    <div>
      <div className="words">
        <AgentText text={"**Two** [trains](https://a.example).\n\n```js\nlet a;\n```"} />
      </div>
      <CopyButton
        label="Copy the reply"
        className=""
        what={() => ["two", [...page.querySelectorAll(".words")]]}
      />
    </div>,
  );
  await press("button", "Copy the reply");
  const [[[item]]] = write.mock.calls as unknown as [[InstanceType<typeof Item>]][];
  expect(await item.of["text/plain"].text()).toBe("two");
  expect((await item.of["text/html"].text()).replace(/\n/g, "")).toBe(
    '<p><strong>Two</strong> <a href="https://a.example">trains</a>.</p><div><pre><code><span>let</span> a;</code></pre></div>',
  );
});

it("says so when it could not", async () => {
  writeText.mockRejectedValueOnce(new Error("no"));
  await draw(
    <>
      <Toasts />
      <CopyButton label="Copy it" className="" what={() => ["a"]} />
    </>,
  );
  await press("button", "Copy it");
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(document.body.textContent).toContain("Could not copy.");
});
