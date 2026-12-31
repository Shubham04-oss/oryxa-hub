// @vitest-environment happy-dom
// The two menus, by pointer and by keyboard.
import { act } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ThisMac } from "./data/this-mac.ts";
import { ContextMenu, Menu, Popover, SearchMenu, Select } from "./menu.tsx";
import { draw, key, named, press, type } from "./test-kit.tsx";

const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
const rows = (role: string) =>
  [...document.querySelectorAll(`[role=${role}]`)].map((row) => row.textContent);

describe("a menu", () => {
  const show = async () => {
    const picked = vi.fn();
    await draw(
      <Menu
        label="Account"
        width={184}
        trigger={<button type="button">Shubham</button>}
        items={[
          { id: "settings", name: "Settings", more: "⌘,", onPick: () => picked("settings") },
          { id: "out", name: "Sign out", ruleAbove: true, onPick: () => picked("out") },
        ]}
      />,
    );
    return picked;
  };

  it("opens from its button, runs what is picked, and closes", async () => {
    const picked = await show();
    expect(named("menu", "Account")).toBeUndefined();
    await press("button", "Shubham");
    expect(named("menu", "Account")).toBeDefined();
    expect(rows("menuitem")).toEqual(["Settings⌘,", "Sign out"]);
    expect(document.querySelectorAll("[role=separator]")).toHaveLength(1);
    await press("menuitem", "Sign out");
    await settle();
    expect(picked.mock.calls).toEqual([["out"]]);
    expect(named("menu", "Account")).toBeUndefined();
  });

  it("Escape closes it, picks nothing, and gives the button the focus back", async () => {
    const picked = await show();
    named("button", "Shubham")?.focus();
    await press("button", "Shubham");
    await settle();
    await key(document.activeElement ?? document.body, "Escape");
    await settle();
    expect(named("menu", "Account")).toBeUndefined();
    expect(document.activeElement).toBe(named("button", "Shubham"));
    expect(picked).not.toHaveBeenCalled();
  });
});

describe("a menu that picks one", () => {
  const show = async () => {
    const picked = vi.fn();
    const row = (name: string) => ({
      id: name,
      name,
      picked: name === "Member",
      onPick: () => picked(name),
    });
    await draw(
      <Menu
        label="Role"
        width={140}
        trigger={<button type="button">Member now</button>}
        items={["Owner", "Admin", "Member"].map(row)}
      />,
    );
    return picked;
  };
  /** As the keyboard does it: the key, then the press the browser makes of it. */
  const openByKey = async (name: string) => {
    const button = named("button", "Member now") as HTMLElement;
    button.focus();
    await key(button, name);
    if (name === "Enter") await press("button", "Member now");
    await settle();
  };

  it("opens by keyboard on the one it has, so Enter twice changes nothing", async () => {
    await show();
    await openByKey("Enter");
    expect(document.activeElement?.textContent).toBe("Member");
    await key(document.activeElement as Element, "ArrowUp");
    expect(document.activeElement?.textContent).toBe("Admin");
  });

  it("does so whichever key opens it, and lets the pointer go where it likes", async () => {
    await show();
    await openByKey("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Member");
    const owner = named("menuitemradio", "Owner") as HTMLElement;
    for (const kind of ["mouseover", "mousemove"])
      await act(
        async () => void owner.dispatchEvent(new MouseEvent(kind, { bubbles: true, movementX: 1 })),
      );
    await settle();
    expect(document.activeElement).toBe(owner);
  });
});

describe("a menu by the right button", () => {
  const show = async () => {
    const picked = vi.fn();
    const pick = (id: string) => () => picked(id);
    await draw(
      <ContextMenu
        label="More for Mila"
        width={160}
        trigger={<button type="button">Mila</button>}
        items={[
          { id: "turn", name: "Turn off", onPick: pick("turn") },
          { id: "remove", name: "Remove", ruleAbove: true, onPick: pick("remove") },
        ]}
      />,
    );
    return picked;
  };
  const right = async () => {
    const init = { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 90 };
    const event = new MouseEvent("contextmenu", init);
    await act(async () => void named("button", "Mila")?.dispatchEvent(event));
    await settle();
    return event.defaultPrevented;
  };

  it("is ours where there is no Mac to show its own", async () => {
    const picked = await show();
    await right();
    expect(rows("menuitem")).toEqual(["Turn off", "Remove"]);
    await press("menuitem", "Remove");
    expect(picked).toHaveBeenCalledExactlyOnceWith("remove");
  });

  it("is the Mac's own in the app that has it", async () => {
    const menu = vi.fn<NonNullable<ThisMac["menu"]>>();
    window.thisMac = { menu } as unknown as ThisMac;
    onTestFinished(() => {
      window.thisMac = undefined;
    });
    const picked = await show();
    for (const [answer, ...then] of [["remove", ["remove"]], [null], ["gone"]] as const) {
      picked.mockClear();
      menu.mockResolvedValueOnce(answer);
      expect(await right()).toBe(true);
      expect(picked.mock.calls).toEqual(then);
    }
    expect(menu).toHaveBeenCalledWith(
      [
        ...[{ id: "turn", label: "Turn off" }, { separator: true }],
        { id: "remove", label: "Remove" },
      ],
      { x: 40, y: 90 },
    );
    menu.mockRejectedValueOnce(new Error("no window"));
    await right();
    expect(rows("menuitem")).toEqual([]);
  });
});

describe("a menu to search", () => {
  const show = async (value = "Asia/Kolkata") => {
    const picked = vi.fn();
    await draw(
      <SearchMenu
        label="Time zone"
        width={216}
        value={value}
        trigger={<button type="button">Kolkata</button>}
        items={[
          { id: "Asia/Kolkata", name: "Kolkata", more: "14:30" },
          { id: "Asia/Dubai", name: "Dubai", more: "13:00" },
          { id: "Europe/London", name: "London", more: "09:00" },
        ]}
        onPick={picked}
      />,
    );
    await act(async () => [...document.querySelectorAll("button")].at(-1)?.click());
    await settle();
    return picked;
  };
  const search = () => document.querySelector("input[placeholder=Find]") as HTMLInputElement;

  it("lists everything with the picked one ticked, and gives back the id picked", async () => {
    const picked = await show();
    expect(rows("option")).toEqual(["Kolkata14:30", "Dubai13:00", "London09:00"]);
    expect(document.querySelector("[role=option][aria-selected=true]")?.textContent).toBe(
      "Kolkata14:30",
    );
    await press("option", "Dubai13:00");
    expect(picked.mock.calls).toEqual([["Asia/Dubai"]]);
  });

  it("narrows as the person types, and says when nothing is left", async () => {
    const picked = await show("");
    await type(search(), "lon");
    await settle();
    expect(rows("option")).toEqual(["London09:00"]);
    await type(search(), "zzz");
    await settle();
    expect(rows("option")).toEqual([]);
    expect(document.body.textContent).toContain("Nothing found");
    await type(search(), "lon");
    await key(search(), "ArrowDown");
    await key(search(), "Enter");
    expect(picked.mock.calls).toEqual([["Europe/London"]]);
  });
});

describe("the button that says what is picked", () => {
  const options = [
    { id: "admin", name: "Admin" },
    { id: "member", name: "Member" },
  ];

  it("says what and which, and picks another", async () => {
    const picked = vi.fn();
    await draw(<Select label="Role" value="member" options={options} onPick={picked} />);
    expect(named("button", "Role: Member")?.textContent).toBe("Member");
    await press("button", "Role: Member");
    expect(named("menuitemradio", "Member")?.getAttribute("aria-checked")).toBe("true");
    await press("menuitemradio", "Admin");
    expect(picked.mock.calls).toEqual([["admin"]]);
  });

  it("has a line to find in where the list is long", async () => {
    const picked = vi.fn();
    const page = await draw(
      <Select label="Role" value="" options={options} onPick={picked} find />,
    );
    // Nothing is picked: it asks for what it is.
    expect(page.querySelector("button")?.textContent).toBe("Role");
    await act(async () => page.querySelector("button")?.click());
    await settle();
    await type(document.querySelector("input[placeholder=Find]") as HTMLInputElement, "adm");
    await settle();
    await press("option", "Admin");
    expect(picked.mock.calls).toEqual([["admin"]]);
  });
});

it("a pop-over opens from its button with what is in it, and Escape closes it", async () => {
  await draw(
    <Popover label="Before it acts" width={300} trigger={<button type="button">Asks</button>}>
      <button type="button">It asks you first</button>
    </Popover>,
  );
  await press("button", "Asks");
  await settle();
  expect(named("dialog", "Before it acts")?.textContent).toBe("It asks you first");
  await key(document.activeElement ?? document.body, "Escape");
  await settle();
  expect(named("dialog", "Before it acts")).toBeUndefined();
});
