// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { draw, named, press } from "../test-kit.tsx";
import { areTickets, askOf, Tickets } from "./ticket.tsx";

const trains = [
  {
    label: "Book the 08:10 for ₹1,240",
    ticket: { over: "Friday, 1 January", big: "08:10", under: "Mumbai 11:20", price: "₹1,240" },
  },
  { label: "Book the 09:35 for ₹980", ticket: { big: "09:35", seat: "Aisle", price: "₹980" } },
];

it("one ticket of a few is picked, and each says all that is drawn on it", async () => {
  const onPick = vi.fn();
  const page = await draw(
    <Tickets label="Which train?" choices={trains} picked={0} onPick={onPick} />,
  );
  expect(page.querySelector("[role=radiogroup]")?.getAttribute("aria-label")).toBe("Which train?");
  const first = named("radio", "Friday, 1 January, 08:10, Mumbai 11:20, ₹1,240");
  expect(first?.getAttribute("aria-checked")).toBe("true");
  await press("radio", "09:35, ₹980, Aisle");
  expect(onPick).toHaveBeenCalledExactlyOnceWith(1);
});

it("a place has no stub, and nothing is picked any more once it is settled", async () => {
  const rooms = [
    { label: "Hold it", ticket: { big: "Deskhouse", under: "Near", price: "₹9,500" } },
  ];
  const page = await draw(<Tickets label="Which room?" choices={rooms} picked={0} />);
  expect(page.querySelector(".place")?.textContent).toBe("DeskhouseNear₹9,500");
  expect(page.querySelector(".ticket-stub")).toBeNull();
  expect(page.querySelector("[role=radiogroup]")?.getAttribute("aria-readonly")).toBe("true");
});

/** A hub that answers so for the picture, and what it was asked. */
function hubShows(answer: () => Response) {
  const asked: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push([init.method, url, JSON.parse(String(init.body))]);
    return answer();
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:it");
  const revoked = vi.spyOn(URL, "revokeObjectURL");
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return { asked, revoked };
}
const shownRoom = {
  label: "Hold it",
  ticket: {
    big: "Deskhouse",
    price: "₹9,500",
    picture: { path: "/workspace/rooms/deskhouse.png", alt: "A long table for six" },
  },
};

it.each([
  ["image/png", false],
  ["image/jpeg", true],
  ["image/webp", true],
])(
  "a picture comes from the hub alone, and only a photo is cut to its place: %s",
  async (type, isPhoto) => {
    const hub = hubShows(() => new Response("it", { headers: { "content-type": type } }));
    const page = await draw(<Tickets label="Which room?" choices={[shownRoom]} picked={0} />);
    const picture = () => page.querySelector(".place > .place-picture");
    await vi.waitFor(() => expect(picture()?.querySelector("img")).not.toBeNull());
    expect(hub.asked).toEqual([
      ["POST", "/eve/v1/hub/pictures", { path: "/workspace/rooms/deskhouse.png" }],
    ]);
    const img = picture()?.querySelector("img");
    expect([img?.getAttribute("src"), img?.alt]).toEqual(["blob:it", "A long table for six"]);
    expect(picture()?.hasAttribute("data-photo")).toBe(isPhoto);
    expect(named("radio", "Deskhouse, ₹9,500, A long table for six")).toBeDefined();
    // One that the browser cannot draw after all is no broken picture.
    await act(async () => void img?.dispatchEvent(new Event("error")));
    expect(picture()).toBeNull();
  },
);

it("a picture that cannot be had leaves the card as it is without one, with what it shows in words", async () => {
  hubShows(() =>
    Response.json({ ok: false, code: "computer_asleep", error: "No." }, { status: 409 }),
  );
  const page = await draw(<Tickets label="Which room?" choices={[shownRoom]} picked={0} />);
  await vi.waitFor(() => expect(page.querySelector(".place-picture")).toBeNull());
  expect(page.querySelector(".place")?.textContent).toBe("Deskhouse₹9,500");
  expect(named("radio", "Deskhouse, ₹9,500, A long table for six")).toBeDefined();
});

it("a picture makes a place of any ticket, and nothing that it says is lost", async () => {
  hubShows(() => new Response("it", { headers: { "content-type": "image/png" } }));
  const ticket = { ...shownRoom.ticket, over: "Tuesday", note: "Quiet", seat: "Corner" };
  const choices = [{ ...shownRoom, ticket }];
  const page = await draw(<Tickets label="Which room?" choices={choices} picked={0} />);
  expect(page.querySelector(".place")?.textContent).toBe("TuesdayDeskhouseQuiet, Corner₹9,500");
});

it("the row under them asks for the picked one, with the verb that it begins with", () => {
  expect(askOf({ label: "Book the 08:10 for ₹1,240", description: "Free to cancel." })).toEqual({
    title: "Book the 08:10 for ₹1,240?",
    line: "Free to cancel.",
    yes: "Book it",
    no: "Not now",
  });
  expect(askOf({ label: "Hold Deskhouse?" })).toMatchObject({
    title: "Hold Deskhouse?",
    yes: "Hold it",
    no: "Not yet",
  });
  // No verb that this knows: a word that is true of any of them.
  expect(askOf({ label: "constructor" })).toMatchObject({ yes: "Pick it", no: "Not now" });
});

it("choices are tickets only when all of them are", () => {
  expect(areTickets(trains)).toBe(true);
  expect(areTickets([...trains, { label: "Neither" }])).toBe(false);
  expect(areTickets([])).toBe(false);
});
