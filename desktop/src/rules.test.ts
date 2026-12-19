import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { devOrigin, permits, route, userAgent, webOrigin } from "./rules.ts";

const hub = "https://hub.example.com";

describe("the web app's origin", () => {
  test("is Vite's, for development, when nothing is set", () => {
    assert.equal(webOrigin(undefined), "http://localhost:5173");
    assert.equal(webOrigin(""), "http://localhost:5173");
  });

  test("takes an https address, or http on this computer, by origin only", () => {
    assert.equal(webOrigin("https://hub.example.com/today?x=1"), hub);
    assert.equal(webOrigin("http://localhost:5173/"), devOrigin);
    assert.equal(webOrigin("http://127.0.0.1:5173"), "http://127.0.0.1:5173");
  });

  test("refuses plain http across the network and anything that is not a web address", () => {
    for (const setting of [
      "http://hub.example.com",
      "file:///tmp/index.html",
      "javascript:alert(1)",
      "not a url",
    ])
      assert.throws(() => webOrigin(setting), /HUB_WEB_ORIGIN/, setting);
  });
});

describe("where a link goes", () => {
  test("keeps the web app's own pages in the window", () => {
    for (const url of [`${hub}/`, `${hub}/today`, `${hub}/agents/a1?tab=1#top`])
      assert.equal(route(url, hub), "window", url);
    assert.equal(route("http://localhost:5173/sign-in", devOrigin), "window");
  });

  test("opens any other web page in the default browser, never in the window", () => {
    for (const url of [
      "https://example.com/doc",
      // look-alikes of the web app's host
      "https://hub.example.com.evil.test/",
      "https://hub.example.com@evil.test/",
      "https://api.hub.example.com/",
      // the same host over plain http
      "http://hub.example.com/today",
      // the same host on another port
      "https://hub.example.com:8443/today",
    ])
      assert.equal(route(url, hub), "browser", url);
    assert.equal(route("http://localhost:5174/", devOrigin), "browser");
    assert.equal(route("http://127.0.0.1:5173/", devOrigin), "browser");
  });

  test("refuses every other scheme", () => {
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,hi",
      "mailto:someone@example.com",
      "slack://open",
      "about:blank",
      "",
      "not a url",
    ])
      assert.equal(route(url, hub), "refuse", url);
  });
});

describe("permissions", () => {
  test("gives the web app notifications, copying and full screen", () => {
    for (const permission of ["notifications", "clipboard-sanitized-write", "fullscreen"])
      assert.equal(permits(permission, `${hub}/today`, hub), true, permission);
  });

  test("refuses every other permission, even to the web app", () => {
    for (const permission of [
      "media",
      "geolocation",
      "clipboard-read",
      "display-capture",
      "openExternal",
      "hid",
      "serial",
      "usb",
    ])
      assert.equal(permits(permission, `${hub}/`, hub), false, permission);
  });

  test("gives nothing to any other origin", () => {
    for (const url of [
      "https://example.com/",
      "https://hub.example.com.evil.test/",
      "http://hub.example.com/",
      "https://hub.example.com:8443/",
      "file:///Users/",
      "",
    ])
      assert.equal(permits("notifications", url, hub), false, url);
  });
});

test("adds the Mac app's token to the user agent", () => {
  assert.equal(
    userAgent("Mozilla/5.0 (Macintosh)", "0.1.0"),
    "Mozilla/5.0 (Macintosh) OryxaHubMac/0.1.0",
  );
});
