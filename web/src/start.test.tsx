// @vitest-environment happy-dom
// The script in index.html, which loads the page again while a file of the app is missing.
import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";

const page = readFileSync("index.html", "utf8");
const reload = vi.fn();
new Function("location", /<script>([\s\S]*?)<\/script>/.exec(page)?.[1] ?? "")({ reload });

/** A file that fails tells its own element only, and never bubbles. */
function fails(name: "src" | "href", address: string) {
  const file = document.createElement("i");
  file.setAttribute(name, address);
  document.body.append(file);
  file.dispatchEvent(new Event("error"));
  vi.advanceTimersByTime(60_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  reload.mockClear();
  document.body.innerHTML = `<div id="root"></div>`;
  return () => vi.useRealTimers();
});

test("just after a publish the page loads again when a file of the app is not there yet", () => {
  fails("src", "/assets/index-new.js");
  expect(reload).toHaveBeenCalledTimes(1);
  fails("href", "/assets/index-new.css");
  expect(reload).toHaveBeenCalledTimes(2);
});

test("it never does once the app is there, or for what is not the app's own", () => {
  // Cloudflare adds its analytics to the page, and a blocker may stop them every time.
  fails("src", "https://static.cloudflareinsights.com/beacon.min.js");
  dispatchEvent(new Event("error"));
  document.getElementById("root")?.append("the app");
  fails("src", "/assets/live-view.js");
  vi.advanceTimersByTime(60_000);
  expect(reload).not.toHaveBeenCalled();
});
