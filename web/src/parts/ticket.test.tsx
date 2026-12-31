// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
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
  expect(page.querySelector(".tickets")?.hasAttribute("data-settled")).toBe(true);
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
