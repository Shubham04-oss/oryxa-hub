// The shared pieces.
import { describe, expect, it } from "vitest";
import { noop, render } from "./test-kit.tsx";
import { ConfirmDialog, waited } from "./ui.tsx";

describe("waited", () => {
  it("uses the largest whole unit", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    expect(waited("2026-12-18T11:55:00Z", now)).toBe("5 min");
    expect(waited("2026-12-18T09:00:00Z", now)).toBe("3 h");
    expect(waited("2026-12-17T11:00:00Z", now)).toBe("1 day");
    expect(waited("2026-12-15T12:00:00Z", now)).toBe("3 days");
  });
});

describe("confirm dialog", () => {
  it("keeps the confirm button off until the word is typed", async () => {
    const html = await render(
      <ConfirmDialog
        title="Delete?"
        confirmLabel="Delete"
        word="delete"
        onConfirm={noop}
        onCancel={noop}
      >
        <p>Gone for good.</p>
      </ConfirmDialog>,
    );
    expect(html).toContain("Type &quot;delete&quot; to confirm");
    expect(html).toMatch(/<button type="button" disabled="">Delete<\/button>/);
  });
});
