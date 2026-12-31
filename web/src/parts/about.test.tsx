import { expect, it } from "vitest";
import { drawingFor, drawingOf } from "./about.ts";

it("a file's kind picks its drawing, and what it is about where it is a text", () => {
  for (const [name, type, drawing] of [
    ["Whiteboard.jpg", "image/jpeg", "photo"],
    ["IMG_0042", "image/heic", "photo"],
    ["Scan.HEIC", "", "photo"],
    // A photo of an invoice is a photo.
    ["Invoice 1042.png", "", "photo"],
    ["Three places compared.xlsx", "", "table"],
    ["people.csv", "text/csv", "table"],
    ["October receipts.zip", "", "apps"],
    ["Invoice 1042.pdf", "", "bill"],
    ["Booking at Deskhouse.pdf", "", "calendar"],
    ["Design review notes.pdf", "", "pencil"],
    ["Monday call.pdf", "", "phone"],
    ["Launch plan.pdf", "", "page"],
    ["", "", "page"],
  ])
    expect(drawingOf(name, type), name).toBe(drawing);
});

it("words pick the first that fits, whole ones only, or what they are told", () => {
  expect(drawingFor("Water the plants", "bell")).toBe("plant");
  expect(drawingFor("Send Dev the new price list", "bell")).toBe("tag");
  // No "pay" in "Taipay", nor "rent" in "current".
  expect(drawingFor("Current state of Taipay", "bell")).toBe("bell");
});
