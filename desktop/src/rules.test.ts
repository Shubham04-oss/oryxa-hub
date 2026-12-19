import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  devOrigin,
  minSize,
  pages,
  permits,
  popup,
  restoreBounds,
  route,
  userAgent,
  webOrigin,
  windowMode,
} from "./rules.ts";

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

describe("the menu's pages", () => {
  test("every one opens in the window, on the web app's own origin", () => {
    for (const origin of [hub, devOrigin])
      for (const path of Object.values(pages))
        assert.equal(route(new URL(path, origin).href, origin), "window", path);
  });

  test("every one is a route the web app has", () => {
    const router = readFileSync(new URL("../../web/src/router.tsx", import.meta.url), "utf8");
    for (const path of Object.values(pages))
      assert.match(router, new RegExp(`path: "${path}"`), path);
  });

  test("map to the design's items", () => {
    assert.deepEqual(pages, {
      newChat: "/",
      settings: "/settings",
      today: "/today",
      inbox: "/inbox",
      agents: "/agents",
    });
  });
});

describe("the window's saved place", () => {
  const main = { x: 0, y: 25, width: 1728, height: 1092 };
  const right = { x: 1728, y: 0, width: 2560, height: 1440 };

  test("is kept when it still fits its screen", () => {
    const place = { x: 200, y: 100, width: 1280, height: 820 };
    assert.deepEqual(restoreBounds(place, [main, right]), place);
    const there = { x: 2000, y: 200, width: 1600, height: 1000 };
    assert.deepEqual(restoreBounds(there, [main, right]), there);
  });

  test("is moved back onto its screen when it hangs off an edge", () => {
    assert.deepEqual(restoreBounds({ x: 1200, y: -40, width: 1000, height: 700 }, [main]), {
      x: 728,
      y: 25,
      width: 1000,
      height: 700,
    });
  });

  test("moves to the main screen when its screen is gone, and shrinks to fit it", () => {
    assert.deepEqual(restoreBounds({ x: 2400, y: 200, width: 2000, height: 1300 }, [main]), {
      x: 0,
      y: 25,
      width: 1728,
      height: 1092,
    });
  });

  test("is never smaller than the window's minimum", () => {
    assert.deepEqual(restoreBounds({ x: 10, y: 30, width: 300, height: 200 }, [main]), {
      x: 10,
      y: 30,
      ...minSize,
    });
  });

  test("is ignored when it isn't a place", () => {
    for (const saved of [
      undefined,
      null,
      "x",
      {},
      { x: 0, y: 0, width: 0, height: 600 },
      { x: 0, y: 0, width: Number.NaN, height: 600 },
      { x: "0", y: 0, width: 800, height: 600 },
    ])
      assert.equal(restoreBounds(saved, [main]), undefined, JSON.stringify(saved));
    assert.equal(restoreBounds({ x: 0, y: 0, width: 800, height: 600 }, []), undefined);
  });
});

describe("which window a page shows in", () => {
  test("sign in and sign up are the pop-up, at the design's size", () => {
    for (const path of ["/sign-in", "/sign-up", "/sign-in?returnTo=%2Fchat%2Fx"]) {
      assert.equal(windowMode(`${devOrigin}${path}`, devOrigin), "popup", path);
    }
    assert.deepEqual(popup, { width: 920, height: 680 });
  });

  test("every other page, another site and junk are the app's window", () => {
    for (const url of [
      `${devOrigin}/`,
      `${devOrigin}/settings`,
      `${devOrigin}/sign-ins`,
      `${devOrigin}/chat/sign-in`,
      "https://evil.test/sign-in",
      "http://localhost:5174/sign-in",
      "not a url",
    ]) {
      assert.equal(windowMode(url, devOrigin), "app", url);
    }
  });
});
