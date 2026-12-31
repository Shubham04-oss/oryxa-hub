// @vitest-environment happy-dom
// The small window under the Mac's menu bar icon. The pages that are one sheet are in people.test.tsx.
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import type { ThisMac } from "./data/this-mac.ts";
import { MenuBarPage } from "./pages/menu-bar.tsx";
import { draw } from "./test-kit.tsx";

const person = { id: "u1", email: null, organizationName: "Acme", role: "owner", standIn: false };
afterEach(() => vi.unstubAllGlobals());

it("the small window of the Mac's menu bar says what waits, and how high it is", async () => {
  const fit = vi.fn();
  window.thisMac = { menuBar: { fit } } as unknown as ThisMac;
  onTestFinished(() => void delete window.thisMac);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(readonly tell: () => void) {}
      observe() {
        this.tell();
      }
      disconnect() {}
    },
  );
  const bar = async (inboxCount: number, as: object | undefined) => {
    vi.stubGlobal("fetch", async () => Response.json({ displayName: "Ada", inboxCount }));
    document.body.replaceChildren();
    await draw(
      <SessionProvider value={{ status: "signed-in", person: as } as unknown as Session}>
        <MenuBarPage />
      </SessionProvider>,
    );
    return [
      document.querySelector("h1")?.textContent,
      document.querySelector("a")?.getAttribute("href"),
    ];
  };
  expect(await bar(3, person)).toEqual(["3 waiting for you", "/inbox"]);
  expect(await bar(0, person)).toEqual(["Nothing needs you", "/inbox"]);
  expect(await bar(3, undefined)).toEqual([undefined, "/sign-in"]);
  expect(fit).toHaveBeenCalledTimes(3);
});
