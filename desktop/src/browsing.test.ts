import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  isAway,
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

  test("may come as IPv6 on a phone's network, and counts by the address inside", () => {
    assert.equal(isAway("64:ff9b::808:808"), true);
    assert.equal(isAway("64:ff9b::8.8.8.8"), true);
    assert.equal(isAway("64:ff9b::c0a8:101"), false);
    assert.equal(isAway("64:ff9b::7f00:1"), false);
    assert.equal(isAway("64:ff9b::1"), false);
  });
});

describe("what a page in the Browser may load", () => {
  const names: Record<string, string[]> = {
    "example.com": ["93.184.215.14"],
    "cdn.example.com": ["93.184.215.15", "2606:4700::1"],
    "rebind.example.com": ["93.184.215.14", "192.168.1.1"],
    "router.home": ["192.168.1.1"],
    "hub.example.com": ["93.184.215.16"],
  };
  const resolve = async (host: string) => {
    const found = names[host];
    if (!found) throw new Error("not found");
    return found;
  };
  const may = (
    url: string,
    { main = false, on = "https://example.com/", typed = [] as string[] } = {},
  ) => mayLoad({ url, main, on }, { hub, typed: new Set(typed), resolve });

  test("is anything on the web", async () => {
    assert.equal(await may("https://example.com/", { main: true, on: "" }), true);
    assert.equal(await may("https://cdn.example.com/a.js"), true);
    assert.equal(await may("wss://cdn.example.com/live"), true);
  });

  test("is nothing on this Mac or its network, by number or by name", async () => {
    for (const url of [
      "http://127.0.0.1:3000/",
      "http://localhost:3000/",
      "http://app.localhost/",
      "http://[::1]/",
      "http://192.168.1.1/admin",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://router.home/",
      "http://printer.local/",
      "ws://192.168.1.1/",
      // One of its addresses is enough: the next one asked for could be that one.
      "https://rebind.example.com/",
    ])
      for (const main of [true, false]) assert.equal(await may(url, { main }), false, url);
  });

  test("is what the person typed, and what that page itself loads from there", async () => {
    const typed = ["localhost:3000"];
    assert.equal(await may("http://localhost:3000/", { main: true, on: "", typed }), true);
    assert.equal(await may("http://localhost:3000/login", { main: true, typed }), true);
    const on = "http://localhost:3000/";
    assert.equal(await may("http://localhost:3000/app.js", { on, typed }), true);
    assert.equal(await may("http://127.0.0.1:8000/api", { on, typed }), true);
    // Another port is another program, and a page elsewhere never reaches either.
    assert.equal(await may("http://localhost:9000/", { main: true, typed }), false);
    assert.equal(await may("http://localhost:3000/app.js", { typed }), false);
  });

  test("is never the hub", async () => {
    for (const main of [true, false])
      assert.equal(
        await may("https://hub.example.com/", { main, typed: ["hub.example.com"] }),
        false,
      );
  });

  test("is left to fail by itself when its name leads nowhere", async () => {
    assert.equal(await may("https://gone.example.com/", { main: true }), true);
  });
});

describe("what the person typed", () => {
  const resolve = async (host: string) => (host === "router.home" ? ["10.0.0.1"] : ["8.8.8.8"]);

  test("opens, and its host counts as theirs only on this Mac or its network", async () => {
    const typed = new Set<string>();
    const go = (text: string) => typedPage(text, { hub, typed, resolve });
    assert.equal(await go("example.com/a"), "https://example.com/a");
    assert.equal(await go("a search"), "https://www.google.com/search?q=a+search");
    // Else it could lead its own name to the person's network later, and be let in.
    assert.deepEqual([...typed], []);
    assert.equal(await go("localhost:3000/x"), "http://localhost:3000/x");
    assert.equal(await go("http://router.home"), "http://router.home/");
    assert.deepEqual([...typed], ["localhost:3000", "router.home"]);
  });

  test("is not the hub, nor no address at all", async () => {
    const typed = new Set<string>();
    for (const text of ["hub.example.com", hub, "", "file:///etc/passwd"])
      assert.equal(await typedPage(text, { hub, typed, resolve }), undefined, text);
    assert.equal(typed.size, 0);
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
