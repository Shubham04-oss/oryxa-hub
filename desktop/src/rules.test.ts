import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import {
  barPage,
  barPlace,
  deepLink,
  devOrigin,
  isBarPage,
  isSession,
  lights,
  lightsAt,
  minSize,
  oneByOne,
  onScreen,
  pageAt,
  pages,
  pendingDeepLink,
  permits,
  popup,
  restoreBounds,
  route,
  runsFrom,
  userAgent,
  webOrigin,
  windowMode,
  withMacKey,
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
    // A built app that was told of none shows nothing, rather than whatever answers on this Mac.
    assert.throws(() => webOrigin(undefined, true), /HUB_WEB_ORIGIN/);
    assert.equal(webOrigin(hub, true), hub);
  });
});

describe("where a link goes", () => {
  test("keeps the web app's own pages in the window", () => {
    for (const url of [`${hub}/`, `${hub}/today`, `${hub}/chat/a1?tab=1#top`])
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
      // our own links come in from macOS (deepLink), never from a page in the window
      "oryxa://open",
      "oryxa://connected?session_uri=abc",
      "about:blank",
      "",
      "not a url",
    ])
      assert.equal(route(url, hub), "refuse", url);
  });
});

describe("an oryxa:// link", () => {
  test("focuses the window for oryxa://open without navigating", () => {
    for (const link of ["oryxa://open", "oryxa://open/"]) {
      assert.deepEqual(deepLink(link), { kind: "focus" }, link);
    }
  });

  test("never lets a cold-launch oryxa://open drop a pending invite or connected link", () => {
    const focus = deepLink("oryxa://open");
    const invite = deepLink("oryxa://invite?token=abc");
    const connected = deepLink("oryxa://connected?session_uri=xyz");
    assert.ok(focus && invite && connected);
    assert.deepEqual(pendingDeepLink(undefined, focus), focus);
    assert.deepEqual(pendingDeepLink(undefined, invite), invite);
    assert.deepEqual(pendingDeepLink(invite, focus), invite);
    assert.deepEqual(pendingDeepLink(connected, focus), connected);
    assert.deepEqual(pendingDeepLink(focus, connected), connected);
    assert.deepEqual(pendingDeepLink(invite, connected), connected);
  });

  test("opens the page it names, with its one value", () => {
    for (const [link, path] of [
      ["oryxa://connected?session_uri=abc_123", "/connected?session_uri=abc_123"],
      ["oryxa://connected/?session_uri=abc_123", "/connected?session_uri=abc_123"],
      ["oryxa://invite?token=abc", "/invite?token=abc"],
      ["oryxa://invite?invitation_token=abc", "/invite?invitation_token=abc"],
      [
        `oryxa://connected?session_uri=${"a".repeat(2000)}`,
        `/connected?session_uri=${"a".repeat(2000)}`,
      ],
    ] as const) {
      assert.deepEqual(deepLink(link), { kind: "navigate", path }, link);
      assert.equal(route(new URL(path, hub).href, hub), "window", path);
    }
  });

  test("keeps the value whole, and inside its own parameter", () => {
    for (const value of [
      "https://a.test/s?x=1&y=2#z",
      "a+b/c==",
      "a b",
      "%2e%2e/",
      "é✓",
      "'\"</",
    ]) {
      const action = deepLink(`oryxa://connected?session_uri=${encodeURIComponent(value)}`);
      assert.ok(action?.kind === "navigate", value);
      const url = new URL(action.path, hub);
      assert.equal(url.pathname, "/connected");
      assert.deepEqual([...url.searchParams], [["session_uri", value]]);
      assert.equal(url.hash, "");
    }
  });

  test("is refused when it is anything else", () => {
    for (const link of [
      // other schemes
      "https://open",
      "https://connected?session_uri=a",
      "http://connected?session_uri=a",
      "file://connected?session_uri=a",
      "javascript:alert(1)",
      "data:text/html,hi",
      "oryxa-hub://connected?session_uri=a",
      // invalid oryxa://open variants
      "oryxa://OPEN",
      "oryxa:///open",
      "oryxa:open",
      "oryxa://open/chat",
      "oryxa://open//",
      "oryxa://open/../settings",
      "oryxa://open?",
      "oryxa://open/?",
      "oryxa://open?x=1",
      "oryxa://open?session_uri=a",
      "oryxa://open#",
      "oryxa://open/#",
      "oryxa://open#top",
      "oryxa://user@open",
      "oryxa://user:secret@open",
      "oryxa://@open",
      "oryxa://open:8080",
      "oryxa://open:",
      "oryxa://open%00",
      // no host, or one that is not on the list
      "oryxa:",
      "oryxa://",
      "oryxa://?session_uri=a",
      "oryxa:connected?session_uri=a",
      "oryxa:///connected?session_uri=a",
      "oryxa://settings?session_uri=a",
      "oryxa://CONNECTED?session_uri=a",
      "oryxa://connected.evil.test?session_uri=a",
      "oryxa://hub.example.com/connected?session_uri=a",
      // names every object has
      "oryxa://__proto__?session_uri=a",
      "oryxa://constructor?name=a",
      "oryxa://toString?length=a",
      "oryxa://connected?__proto__=a",
      "oryxa://connected?constructor=a",
      // a path
      "oryxa://connected/settings?session_uri=a",
      "oryxa://connected/../settings?session_uri=a",
      "oryxa://connected//evil.test?session_uri=a",
      "oryxa://connected/%2e%2e/settings?session_uri=a",
      // a user, a password, a port, a fragment
      "oryxa://user@connected?session_uri=a",
      "oryxa://user:secret@connected?session_uri=a",
      "oryxa://:secret@connected?session_uri=a",
      "oryxa://connected:8080?session_uri=a",
      "oryxa://connected?session_uri=a#top",
      // no value, more than one, or another page's
      "oryxa://connected",
      "oryxa://connected?",
      "oryxa://connected?session_uri",
      "oryxa://connected?session_uri=",
      "oryxa://connected?session_uri=a&session_uri=b",
      "oryxa://connected?session_uri=a&next=/settings",
      "oryxa://connected?SESSION_URI=a",
      "oryxa://connected?token=a",
      "oryxa://invite?session_uri=a",
      "oryxa://invite?token=a&invitation_token=b",
      // too long, or with control characters
      `oryxa://connected?session_uri=${"a".repeat(2001)}`,
      "oryxa://connected?session_uri=a%00b",
      "oryxa://connected?session_uri=a%0Ab",
      "oryxa://connected?session_uri=a%0D%0Ab",
      "oryxa://connected?session_uri=a%7Fb",
      "oryxa://connected?session_uri=a%C2%85b",
      // not a link at all
      "",
      "connected?session_uri=a",
      "/connected?session_uri=a",
      "not a url",
    ])
      assert.equal(deepLink(link), undefined, link);
  });

  test("is macOS's to send to the built app", () => {
    const { build } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    assert.deepEqual(build.protocols, [{ name: "Oryxa Hub", schemes: ["oryxa"], role: "Viewer" }]);
  });
});

describe("what a program is started with", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "home-")));
  const folder = join(home, "code", "my mcp");
  mkdirSync(join(folder, "bin"), { recursive: true });
  mkdirSync(join(home, "code", "my mcp 2"));
  symlinkSync(folder, join(home, "link"));
  // What the agent can make of a file in its folder: a link out of it, or nothing for a moment.
  symlinkSync("/usr/bin", join(folder, "out"));
  symlinkSync(join(folder, "gone.json"), join(home, "settings.json"));
  symlinkSync("code/my mcp/gone.json", join(home, "near.json"));
  symlinkSync("/usr/bin", join(home, "elsewhere"));
  symlinkSync(join(home, "round"), join(home, "round"));
  after(() => rmSync(home, { recursive: true }));
  const inIt = (...words: string[]) => runsFrom(folder, home, words);

  test("is from the agent's folder however it is written, there yet or not", () => {
    for (const words of [
      [join(folder, "server.js")],
      ["node", folder],
      ["node", "code/my mcp/server.js"],
      ["~/code/my mcp/server"],
      [`--directory=${folder}`],
      // A link to it, with a file that the agent has yet to write.
      ["node", join(home, "link", "new", "server.js")],
      ["sh", "-c", `cd ${join(home, "link")} && node server.js`],
      [`/usr/bin:${join(home, "link", "bin")}`],
      [join(folder, "out", "node")],
      [join(home, "link", "out", "node")],
      [join(home, "settings.json")],
      ["near.json"],
      // Up from where the link leads, and not from where it is.
      [`elsewhere/../..${folder}/it.js`],
      [`/usr/bin:${join(folder, "bin")}:/bin`],
    ])
      assert.equal(inIt(...words), true, words.join(" "));
  });

  test("is not where it only sounds like it", () => {
    for (const words of [
      [],
      ["npx", "-y", "@modelcontextprotocol/server-postgres", "postgres://ada:k@localhost/db"],
      ["node", join(home, "code", "my mcp 2", "server.js")],
      ["node", join(home, "code")],
      [join(home, "elsewhere", "node"), join(home, "round", "it.js")],
      ["server.js", "", "~", ".", "a\0b", "x".repeat(100_000)],
    ])
      assert.equal(inIt(...words), false, words.join(" ").slice(0, 80));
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
      home: "/today",
      inbox: "/inbox",
      settings: "/settings",
    });
  });
});

test("the window's buttons stand where the page draws them, however large View → Zoom makes it", () => {
  // The middle of its 48px strip is that of the buttons, which stay 14 high.
  for (const [zoom, x, y] of [
    [1.2, 22, 22],
    [0.69, 12, 10],
    [0.25, 5, 0],
    [3, 54, 65],
  ] as const)
    assert.deepEqual(lightsAt(lights, zoom), { x, y }, String(zoom));
  assert.equal(lightsAt({ x: 90, y: 17 }, 0.5), undefined);
});

test("the page may move the window's buttons about in its corner, and nowhere else", () => {
  assert.deepEqual(lightsAt(lights), lights);
  assert.deepEqual(lightsAt({ x: 44.4, y: 26.5 }), { x: 44, y: 27 });
  assert.deepEqual(lightsAt({ x: 0, y: 80 }), { x: 0, y: 80 });
  for (const at of [
    ...[undefined, null, 7, "18,17", [], {}, { x: 18 }, { x: "18", y: 17 }],
    ...[
      { x: -1, y: 17 },
      { x: 18, y: 81 },
      { x: Number.NaN, y: 17 },
      { x: 18, y: Infinity },
    ],
  ])
    assert.equal(lightsAt(at), undefined, JSON.stringify(at));
});

describe("the small window under the menu bar's icon", () => {
  test("shows one page of the web app's, and only from its own origin", () => {
    assert.equal(isBarPage(hub + barPage, hub), true);
    assert.equal(isBarPage(`${hub}${barPage}?x=1`, hub), true);
    for (const url of [
      ...[hub, `${hub}/menu-bar/x`, `${hub}/chat/menu-bar`, `${hub}/sign-in`],
      ...[`https://evil.example${barPage}`, `http://hub.example.com${barPage}`, "about:blank", ""],
    ])
      assert.equal(isBarPage(url, hub), false, url);
  });

  test("opens only the web app's own pages, by their path", () => {
    assert.equal(pageAt("/chat/new?seat=1#x", hub), `${hub}/chat/new?seat=1#x`);
    for (const path of [
      ...["//evil.example/x", "/\\evil.example/x", "/\t/evil.example", "https://evil.example/"],
      ...["chat/1", "", "javascript:alert(1)", `/${"x".repeat(2000)}`, undefined, null, 7, ["/"]],
    ])
      assert.equal(pageAt(path, hub), undefined, String(path));
  });

  test("hangs under the icon, as high as its page is, on the screen the icon is on", () => {
    // As drawn: a bar of 32, the icon in the middle of 1147 and 1182, and the window at 860 and 40.
    const screen = { x: 0, y: 32, width: 1408, height: 904 };
    const icon = { x: 1147, y: 0, width: 35, height: 32 };
    assert.deepEqual(barPlace(icon, 484, screen), { x: 860, y: 40, width: 372, height: 484 });
    // Never over an edge of that screen, however far to the side the icon is, or on another one.
    assert.equal(barPlace({ ...icon, x: 1370 }, 484, screen).x, 1408 - 372 - 8);
    assert.equal(barPlace({ ...icon, x: 4 }, 484, screen).x, 8);
    const left = { x: -1920, y: 25, width: 1920, height: 1055 };
    assert.deepEqual(barPlace({ ...icon, x: -300, height: 24 }, 300, left), {
      ...{ x: -587, y: 33, width: 372, height: 300 },
    });
    // As large as its page, by View → Zoom In.
    assert.deepEqual(barPlace(icon, 484, screen, 1.2), { x: 799, y: 40, width: 446, height: 581 });
    // Nor higher than there is room for, or too low to be seen.
    assert.equal(barPlace(icon, 5000, screen).height, 904 - 16);
    assert.equal(barPlace(icon, 1, screen).height, 80);
    // In full screen the bar comes down over the screen: still under it.
    assert.equal(barPlace(icon, 484, { x: 0, y: 0, width: 1408, height: 936 }).y, 40);
    // An icon that is not to be seen: in the corner where it would be.
    for (const none of [undefined, { x: 0, y: 0, width: 0, height: 0 }])
      assert.deepEqual(barPlace(none, 484, screen), { x: 1028, y: 40, width: 372, height: 484 });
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
  test("sign in, sign up and an invitation are the pop-up, at the design's size", () => {
    for (const path of [
      "/sign-in",
      "/sign-up",
      "/sign-in?returnTo=%2Fchat%2Fx",
      "/invite",
      "/invite?token=abc",
    ]) {
      assert.equal(windowMode(`${devOrigin}${path}`, devOrigin), "popup", path);
    }
    assert.deepEqual(popup, { width: 920, height: 680 });
  });

  test("every other page, another site and junk are the app's window", () => {
    for (const url of [
      `${devOrigin}/`,
      `${devOrigin}/settings`,
      `${devOrigin}/sign-ins`,
      `${devOrigin}/invites`,
      `${devOrigin}/connected?session_uri=abc`,
      `${devOrigin}/chat/sign-in`,
      "https://evil.test/sign-in",
      "http://localhost:5174/sign-in",
      "not a url",
    ]) {
      assert.equal(windowMode(url, devOrigin), "app", url);
    }
  });
});

describe("this Mac's key", () => {
  const key = "a1".repeat(32);
  const said = {
    url: `${hub}/eve/v1/session`,
    method: "POST",
    page: true,
    mainFrame: true,
    headers: { "content-type": "application/json", "x-oryxa-seat": "claude" },
  };

  test("goes on a message to the agent from the web app's own page", () => {
    for (const path of ["", "/ses_abc", "/ses_abc/cancel", "?x=1"]) {
      const url = `${said.url}${path}`;
      assert.deepEqual(
        withMacKey({ ...said, url }, hub, key),
        { ...said.headers, "x-oryxa-mac": key },
        path,
      );
    }
  });

  test("goes on an answer from the Inbox or a job's card, which may be to what the agent here asks", () => {
    const url = `${hub}/eve/v1/hub/inbox/0b9d3c1e-6a53-4c39-9d0e-3a52c2b6a111`;
    const headers = { ...said.headers, "x-oryxa-mac": key };
    assert.deepEqual(withMacKey({ ...said, url }, hub, key), headers);
    // Not to read it, nor from a frame.
    for (const other of [{ method: "GET" }, { mainFrame: false }])
      assert.deepEqual(withMacKey({ ...said, url, ...other }, hub, key), said.headers);
  });

  test("goes on what sets a routine or the brief, which later run on this Mac", () => {
    const headers = { ...said.headers, "x-oryxa-mac": key };
    for (const [method, path] of [
      ["POST", "schedules"],
      ["PATCH", "schedules/0b9d3c1e-6a53-4c39-9d0e-3a52c2b6a111"],
      ["PUT", "brief"],
    ] as const) {
      const sets = { ...said, method, url: `${hub}/eve/v1/hub/${path}` };
      assert.deepEqual(withMacKey(sets, hub, key), headers, path);
      // Not to read them or stop one, nor from a frame.
      for (const other of [{ method: "GET" }, { method: "DELETE" }, { mainFrame: false }])
        assert.deepEqual(withMacKey({ ...sets, ...other }, hub, key), said.headers, path);
    }
    const near = { ...said, url: `${hub}/eve/v1/hub/schedulesque` };
    assert.deepEqual(withMacKey(near, hub, key), said.headers);
  });

  test("goes nowhere else, and one a page made up is taken off or written over", () => {
    const forged = { ...said.headers, "X-Oryxa-Mac": "forged", "x-oryxa-mac": "forged" };
    assert.deepEqual(withMacKey({ ...said, headers: forged }, hub, key), {
      ...said.headers,
      "x-oryxa-mac": key,
    });
    for (const elsewhere of [
      { mainFrame: false },
      { method: "GET" },
      { method: "PUT" },
      { url: `${hub}/eve/v1/sessions` },
      { url: `${hub}/eve/v1/hub/inbox` },
      { url: `${hub}/eve/v1/hub/jobs/stop` },
      { url: `${hub}/eve/v1/hub/mac/events` },
      { url: `${hub}/` },
      { url: "https://evil.example/eve/v1/session" },
      { url: "https://hub.example.com.evil.example/eve/v1/session" },
      { url: "http://hub.example.com/eve/v1/session" },
      { url: `https://evil.example/?${hub}/eve/v1/session` },
      { url: "not a url" },
    ])
      assert.deepEqual(
        withMacKey({ ...said, headers: forged, ...elsewhere }, hub, key),
        said.headers,
        JSON.stringify(elsewhere),
      );
  });

  test("stays on this process's own requests to the hub, and only there", () => {
    const own = { method: "GET", page: false, mainFrame: false };
    const headers = { origin: hub, "x-oryxa-mac": key };
    for (const path of ["link", "events"]) {
      const url = `${hub}/eve/v1/hub/mac/${path}`;
      assert.deepEqual(withMacKey({ ...own, url, headers }, hub, key), headers);
      // A shared or service worker has no page either, but it can't know the key.
      for (const forged of ["forged", key.slice(1), `${key}a`, ""])
        assert.deepEqual(
          withMacKey({ ...own, url, headers: { origin: hub, "x-oryxa-mac": forged } }, hub, key),
          { origin: hub },
          forged,
        );
      // One a page was sent on to with the key still on it.
      assert.deepEqual(withMacKey({ ...own, page: true, url, headers }, hub, key), { origin: hub });
    }
    for (const url of ["https://evil.example/eve/v1/hub/mac/link", "http://hub.example.com/", "x"])
      assert.deepEqual(withMacKey({ ...own, url, headers }, hub, key), { origin: hub }, url);
  });

  test("is known to no page: the preload doesn't have it", () => {
    assert.doesNotMatch(
      readFileSync(new URL("mac-preload.ts", import.meta.url), "utf8"),
      /mac-?key|x-oryxa|link\.ts/i,
    );
  });
});

test("only the hub's own session cookie says who is signed in", () => {
  const name = "__Host-hub_session";
  assert.equal(isSession({ name, domain: "hub.example.com" }, hub), true);
  assert.equal(isSession({ name, domain: "localhost" }, devOrigin), true);
  for (const cookie of [
    { name: "theme", domain: "hub.example.com" },
    { name, domain: "evil.example" },
    { name, domain: "example.com" },
    { name, domain: ".hub.example.com" },
    { name, domain: "a.hub.example.com" },
    { name },
  ])
    assert.equal(isSession(cookie, hub), false, JSON.stringify(cookie));
});

test("dialogs show one at a time, and never one whose question is over", async () => {
  const shown: { question: string; answer: (yes: boolean) => void; fail: () => void }[] = [];
  const ask = oneByOne(
    (question: string) =>
      new Promise<boolean>((answer, reject) => {
        shown.push({ question, answer, fail: () => reject(new Error("no window")) });
      }),
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const over = new AbortController();
  const open = new AbortController().signal;
  const answers = [ask("a", open), ask("b", over.signal), ask("c", open), ask("d", open)];
  await settle();
  assert.deepEqual(
    shown.map(({ question }) => question),
    ["a"],
  );
  over.abort();
  shown[0]?.answer(true);
  assert.equal(await answers[0], true);
  assert.equal(await answers[1], false, "stopped while it waited");
  await settle();
  assert.deepEqual(
    shown.map(({ question }) => question),
    ["a", "c"],
  );
  // One that breaks holds up none after it.
  shown[1]?.fail();
  await assert.rejects(answers[2] as Promise<boolean>, /no window/);
  await settle();
  shown[2]?.answer(false);
  assert.equal(await answers[3], false);
  assert.equal(shown.length, 3);
});

describe("a window to draw a sheet on", () => {
  class Window extends EventEmitter {
    now = { visible: true, minimized: false, destroyed: false };
    isVisible = () => this.now.visible;
    isMinimized = () => this.now.minimized;
    isDestroyed = () => this.now.destroyed;
  }
  function setUp(first?: Window) {
    const app = new EventEmitter();
    const at = { window: first };
    const over = new AbortController();
    const got: Window[] = [];
    const wait = onScreen(app, () => at.window, over.signal);
    void wait.then(
      (window) => got.push(window),
      () => {},
    );
    return { app, at, over, got, wait };
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const listeners = (...all: EventEmitter[]) =>
    all.flatMap((one) => one.eventNames().map((name) => one.listenerCount(name)));

  test("is the one on screen, at once", async () => {
    const window = new Window();
    const { app, wait } = setUp(window);
    assert.equal(await wait, window);
    assert.deepEqual(listeners(app, window), []);
  });

  test("is waited for while there is none, or it is hidden or in the Dock", async () => {
    for (const [away, event] of [
      [{ visible: false }, "show"],
      [{ minimized: true }, "restore"],
      [{ visible: false }, "browser-window-focus"],
      [{ destroyed: true }, "browser-window-focus"],
      [undefined, "browser-window-focus"],
    ] as const) {
      const window = new Window();
      Object.assign(window.now, away);
      const { app, at, got } = setUp(away && window);
      const from = event === "browser-window-focus" ? app : window;
      await settle();
      // Another window came to the front, or this one is not there yet.
      app.emit("browser-window-focus");
      await settle();
      assert.deepEqual(got, [], event);
      window.now = { visible: true, minimized: false, destroyed: false };
      at.window = window;
      from.emit(event);
      await settle();
      assert.deepEqual(got, [window], event);
      assert.deepEqual(listeners(app, window), [], event);
    }
  });

  test("is waited for no more once the question is over, and nothing listens on", async () => {
    const window = new Window();
    window.now.minimized = true;
    const { app, over, wait } = setUp(window);
    await settle();
    assert.notDeepEqual(listeners(app, window), []);
    over.abort();
    await assert.rejects(wait, { name: "AbortError" });
    assert.deepEqual(listeners(app, window), []);
  });
});
