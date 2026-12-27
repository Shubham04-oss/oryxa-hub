import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  isAway,
  isPublic,
  isTheirs,
  mayLoad,
  partitionOf,
  plainAgent,
  typedAddress,
  typedPage,
  webPage,
} from "./browsing.ts";

const hub = "https://hub.example.com";

describe("what the person types in the address bar", () => {
  test("opens an address as they mean it", () => {
    for (const [typed, opens] of [
      ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
      [" example.com ", "https://example.com/"],
      ["example.com/pricing", "https://example.com/pricing"],
      ["example.com:8443/x", "https://example.com:8443/x"],
      ["HTTP://Example.com", "http://example.com/"],
      ["8.8.8.8", "https://8.8.8.8/"],
    ])
      assert.equal(typedAddress(typed as string), opens, typed);
  });

  test("opens one on this Mac or their own network without https, which nothing there has", () => {
    for (const [typed, opens] of [
      ["localhost:3000", "http://localhost:3000/"],
      ["localhost", "http://localhost/"],
      ["app.localhost:3000/x", "http://app.localhost:3000/x"],
      ["192.168.1.1", "http://192.168.1.1/"],
      ["127.0.0.1:8080/a", "http://127.0.0.1:8080/a"],
      ["[::1]:5173", "http://[::1]:5173/"],
      ["printer.local", "http://printer.local/"],
      ["https://192.168.1.1", "https://192.168.1.1/"],
    ])
      assert.equal(typedAddress(typed as string), opens, typed);
  });

  test("searches the web for anything else", () => {
    for (const [typed, words] of [
      ["cheap crm for five", "cheap crm for five"],
      ["weather", "weather"],
      ["what is example.com", "what is example.com"],
      ["c++ & rust?", "c++ & rust?"],
      ["1+1=2", "1+1=2"],
      ["note: buy milk", "note: buy milk"],
      ["3.5", "3.5"],
      ["site:example.com crm", "site:example.com crm"],
      ["ada@example.com", "ada@example.com"],
    ]) {
      const url = new URL(typedAddress(typed as string) ?? "");
      assert.equal(`${url.origin}${url.pathname}`, "https://www.google.com/search", typed);
      assert.equal(url.searchParams.get("q"), words);
    }
  });

  test("opens nothing for no words, or an address that is no web page", () => {
    for (const typed of [
      "",
      "   ",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,hi",
      "chrome://settings",
      "about:blank",
      "view-source:https://example.com",
      "https://",
      "file:///Users/ada/my notes.txt",
      "https://me:secret@example.com/",
      "x".repeat(5000),
    ])
      assert.equal(typedAddress(typed), undefined, typed.slice(0, 40));
  });
});

describe("a page the Browser may show", () => {
  test("is on the web, without a sign-in in its address", () => {
    assert.equal(webPage("https://example.com/a", hub), "https://example.com/a");
    assert.equal(webPage("http://example.com", hub), "http://example.com/");
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,hi",
      "oryxa://open",
      "https://me:secret@example.com/",
      "example.com",
      "",
      undefined,
      7,
    ])
      assert.equal(webPage(url, hub), undefined, String(url));
  });

  test("is never the hub itself: signed in there, a page or the agent could say yes for the person", () => {
    for (const url of [
      `${hub}/`,
      `${hub}/chat/1`,
      "http://hub.example.com/",
      "https://HUB.example.com:8443/",
      "https://hub.example.com./",
    ])
      assert.equal(webPage(url, hub), undefined, url);
    assert.equal(webPage("https://example.com/", hub), "https://example.com/");
  });
});

describe("an address away from this Mac and its network", () => {
  test("is a public one", () => {
    for (const ip of ["8.8.8.8", "142.250.1.1", "2606:4700::6810:84e5", "[2606:4700::1]"])
      assert.equal(isAway(ip), true, ip);
    for (const ip of [
      ...["127.0.0.1", "0.0.0.0", "10.0.0.1", "192.168.1.1", "172.16.4.4", "169.254.1.1"],
      ...["100.100.1.1", "224.0.0.251", "::1", "[::1]", "fe80::1", "fd00::1", "::ffff:10.0.0.1"],
      "example.com",
    ])
      assert.equal(isAway(ip), false, ip);
  });

  test("is not this Mac's own, nor its neighbour's, though the whole internet could name it", () => {
    const here = [
      { cidr: "2401:4900:1c80:9::2/64" },
      { cidr: "128.32.5.7/24" },
      // Some have none.
      { cidr: null },
    ];
    for (const ip of ["2401:4900:1c80:9::2", "[2401:4900:1c80:9::77]", "128.32.5.200"])
      assert.equal(isAway(ip, here), false, ip);
    for (const ip of ["2401:4900:1c80:a::2", "128.32.6.1"])
      assert.equal(isAway(ip, here), true, ip);
  });

  test("may come as IPv6 on a phone's network, and counts by the address inside", () => {
    assert.equal(isAway("64:ff9b::808:808"), true);
    assert.equal(isAway("64:ff9b::8.8.8.8"), true);
    assert.equal(isAway("64:ff9b::c0a8:101"), false);
    assert.equal(isAway("64:ff9b::7f00:1"), false);
    assert.equal(isAway("64:ff9b::1"), false);
  });
});

/** Names, and where they lead. */
const names: Record<string, string[]> = {
  "example.com": ["93.184.215.14"],
  "cdn.example.com": ["93.184.215.15", "2606:4700::1"],
  "rebind.example.com": ["93.184.215.14", "192.168.1.1"],
  "router.home": ["192.168.1.1"],
};
const resolve = async (host: string) => {
  const found = names[host];
  if (!found) throw new Error("not found");
  return found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
};
const net = { resolve, isAway: (ip: string) => isAway(ip) };

describe("what a page in the Browser may ask for", () => {
  const may = (url: string, by?: string, typed = new Set<string>()) =>
    mayLoad({ url, by }, { hub, typed, net });
  const stranger = "https://example.com/";

  test("is anything on the web", () => {
    assert.equal(may("https://example.com/"), true);
    assert.equal(may("https://cdn.example.com/a.js", stranger), true);
    assert.equal(may("wss://cdn.example.com/live", stranger), true);
  });

  test("is nothing on this Mac or its network", () => {
    for (const url of [
      "http://127.0.0.1:3000/",
      "http://localhost:3000/",
      "http://app.localhost/",
      "http://[::1]/",
      "http://192.168.1.1/admin",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://printer.local/",
      "http://api.internal/",
      "http://nas.home.arpa/",
      "ws://192.168.1.1/",
    ])
      for (const by of [undefined, stranger, "null", ""])
        assert.equal(may(url, by), false, `${url} by ${by}`);
  });

  test("is what the person typed, for them and for that page alone", () => {
    const typed = new Set(["localhost:3000"]);
    const page = "http://localhost:3000";
    // Theirs: opened, reloaded, gone back to.
    assert.equal(may(`${page}/`, undefined, typed), true);
    assert.equal(may(`${page}/app.js`, `${page}/`, typed), true);
    // A stranger's page neither reads it, sends the person to it, nor posts a form there.
    for (const by of [stranger, "null", ""])
      assert.equal(may(`${page}/delete?all=1`, by, typed), false, by);
    // Another port is another program.
    assert.equal(may("http://localhost:9000/", undefined, typed), false);
  });

  test("is what a page they typed asks for there, which then counts as typed", () => {
    const typed = new Set(["localhost:3000"]);
    const page = "http://localhost:3000/";
    assert.equal(may("http://127.0.0.1:8000/api", page, typed), true);
    assert.equal(may("http://api.internal/", page, typed), true);
    assert.equal(may("https://cdn.example.com/a.js", page, typed), true);
    // A name anyone could own never does, wherever it leads now.
    assert.equal(may("http://router.home/", page, typed), true);
    assert.deepEqual([...typed], ["localhost:3000", "127.0.0.1:8000", "api.internal"]);
    assert.equal(may("http://api.internal/", stranger, typed), false);
  });

  test("is never the hub", () => {
    for (const by of [undefined, stranger])
      assert.equal(may("https://hub.example.com/", by, new Set(["hub.example.com"])), false);
  });
});

describe("a link", () => {
  test("is a public one when all that its name leads to is", async () => {
    const is = (url: string) => isPublic(new URL(url), net);
    assert.equal(await is("https://cdn.example.com/"), true);
    // One that leads nowhere fails by itself, in the Browser.
    assert.equal(await is("https://gone.example.com/"), true);
    for (const url of ["http://router.home/", "http://localhost/", "https://rebind.example.com/"])
      assert.equal(await is(url), false, url);
  });
});

describe("what the person typed", () => {
  test("opens, and its host counts as theirs only when its name can't be a stranger's", () => {
    const go = (text: string) => typedPage(text, hub, net);
    assert.deepEqual(go("example.com/a"), { page: "https://example.com/a" });
    assert.deepEqual(go("a search"), { page: "https://www.google.com/search?q=a+search" });
    assert.deepEqual(go("localhost:3000/x"), {
      page: "http://localhost:3000/x",
      near: "localhost:3000",
    });
    assert.deepEqual(go("http://192.168.1.1"), {
      page: "http://192.168.1.1/",
      near: "192.168.1.1",
    });
    // Its owner could lead it to this network now, and to a page of theirs next.
    assert.deepEqual(go("http://router.home"), { page: "http://router.home/" });
  });

  test("is not the hub, nor no address at all", () => {
    for (const text of ["hub.example.com", hub, "", "file:///etc/passwd"])
      assert.equal(typedPage(text, hub, net), undefined, text);
  });

  test("is known again by the host and port of a connection", () => {
    const typed = new Set(["localhost:3000", "router.home", "[::1]:5173"]);
    for (const [host, port] of [
      ["localhost", 3000],
      ["router.home", 80],
      ["router.home", 443],
      ["::1", 5173],
    ] as const)
      assert.equal(isTheirs(host, port, typed), true, `${host} ${port}`);
    for (const [host, port] of [
      ["localhost", 80],
      ["router.home", 8080],
      ["::1", 80],
    ] as const)
      assert.equal(isTheirs(host, port, typed), false, `${host} ${port}`);
  });
});

test("a page sees a plain Chrome, without this app's name", () => {
  const mac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)";
  for (const app of ["OryxaHub/0.2.0 ", "Oryxa Hub/0.2.0 ", ""])
    assert.equal(
      plainAgent(`${mac} ${app}Chrome/150.0.7871.46 Electron/45.6.1 Safari/537.36`),
      `${mac} Chrome/150.0.7871.46 Safari/537.36`,
    );
});

test("each person's sign-ins are kept apart, under a name that doesn't say whose they are", () => {
  const [ada, bo] = [partitionOf("person_ada"), partitionOf("person_bo")];
  assert.match(ada, /^persist:browser-[0-9a-f]{32}$/);
  assert.notEqual(ada, bo);
  assert.equal(partitionOf("person_ada"), ada);
});
