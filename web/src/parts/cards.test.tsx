// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { draw, named, press } from "../test-kit.tsx";
import { Button } from "../ui.tsx";
import { Card, CardRow, FileSheet, Postcard, PostRow, TwoSides } from "./cards.tsx";
import { Face } from "./people.tsx";

it("post is dashed until it has happened, and says how it stands", async () => {
  const row = (open: boolean, line: string) => (
    <PostRow open={open} title="Remind Kiran Stores" line={line} stamp={null} working={open} />
  );
  const before = (await draw(row(true, "Writing"))).querySelector("article");
  expect(before?.dataset.open).toBe("true");
  expect(before?.getAttribute("aria-label")).toBe("Remind Kiran Stores: Writing");
  expect(before?.querySelector(".ring")).not.toBeNull();
  const after = (await draw(row(false, "Sent, 10:47"))).querySelector("article");
  expect(after?.dataset.open).toBe("false");
  expect(after?.querySelector(".ring")).toBeNull();
});

it("a postcard has an address side only where there is an address", async () => {
  const card = (address?: string[]) => (
    <Postcard open from="Mila asks" title="Send it?" address={address} />
  );
  expect((await draw(card())).querySelector(".postcard-address")).toBeNull();
  expect((await draw(card(["Kiran Stores", "By Gmail"]))).querySelectorAll("li")).toHaveLength(2);
});

it("a card that lies face down can't be pressed, and says nothing", async () => {
  const page = async (down: boolean) =>
    (
      await draw(
        <TwoSides down={down}>
          <Button>Send</Button>
        </TwoSides>,
      )
    ).querySelector(".side-up");
  expect((await page(false))?.hasAttribute("inert")).toBe(false);
  expect((await page(true))?.hasAttribute("inert")).toBe(true);
});

it("a plain card is named by its title", async () => {
  const page = await draw(
    <Card title="Your day">
      <CardRow name="Quiet" line="Nothing rings then" />
    </Card>,
  );
  expect(page.querySelector("section")?.getAttribute("aria-label")).toBe("Your day");
  expect(page.querySelector(".card-row")?.textContent).toBe("QuietNothing rings then");
});

it("a file is picked by a press, and says that it is", async () => {
  const pick = vi.fn();
  await draw(<FileSheet name="Notes.pdf" line="1 page" drawing="pencil" picked onPick={pick} />);
  expect(named("button", "Notes.pdf1 page")?.getAttribute("aria-pressed")).toBe("true");
  await press("button", "Notes.pdf1 page");
  expect(pick).toHaveBeenCalledOnce();
});

it("a face has the first letter as a person sees it, and a colour only once they are here", async () => {
  const page = await draw(
    <>
      <Face name="élodie" tone={1} />
      <Face name="👩‍🚀 Ada" tone={2} open />
    </>,
  );
  const [one, two] = page.querySelectorAll<HTMLElement>(".person");
  expect([one.textContent, one.dataset.tone]).toEqual(["É", "1"]);
  expect([two.textContent, two.dataset.tone]).toEqual(["👩‍🚀", undefined]);
});
