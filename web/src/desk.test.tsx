// @vitest-environment happy-dom
// The pages that are one sheet, as they are until they are the drawn ones: who there is, and the card to
// add one with.
import { useLocation } from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import type { TeamMember } from "./data/team.ts";
import type { ThisMac } from "./data/this-mac.ts";
import { FrameView } from "./frame.tsx";
import { AgentsPage } from "./pages/agents.tsx";
import { MenuBarPage } from "./pages/menu-bar.tsx";
import { TeammatesPage } from "./pages/teammates.tsx";
import { PanelProvider } from "./panel.tsx";
import { SharedProvider } from "./shared.tsx";
import { draw, named, noop, press, ready, type } from "./test-kit.tsx";

const person = { id: "u1", email: null, organizationName: "Acme", role: "owner", standIn: false };
const row = { job: "", instructions: "", permission: "ask", state: "idle" };
const team = ["Ada", "Ben"].map((displayName, i) => ({
  ...{ id: `u${i + 1}`, displayName, title: i ? "Sales" : "", email: null, role: "member" },
  ...{ timeZone: "", status: "active", joinedAt: `2026-01-0${i + 1}`, removedAt: null },
})) as TeamMember[];

let agents: { id: string; name: string }[];
let sent: string[];
let refuses: string | undefined;
let where = "";
beforeEach(() => {
  agents = [
    { ...row, ...{ id: "a1", kind: "main", name: "Atlas" } },
    { ...row, ...{ id: "s1", kind: "specialist", name: "Mila", job: "Invoices" } },
  ];
  [sent, refuses] = [[], undefined];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.replace("/eve/v1/hub/", "");
    const [method, body] = [init.method ?? "GET", init.body ? JSON.parse(String(init.body)) : {}];
    if (method !== "GET") sent.push(`${method} ${path} ${JSON.stringify(body)}`);
    if (method !== "GET" && refuses)
      return Response.json({ ok: false, code: refuses }, { status: 409 });
    if (path.startsWith("team/invitations")) return Response.json({ ok: true, invitation: {} });
    if (!path.startsWith("agents")) return Response.json({ code: "not_found" }, { status: 404 });
    if (method === "POST") agents = [...agents, { ...row, id: "s2", kind: "specialist", ...body }];
    if (method === "PATCH") agents = agents.map((a) => (a.id === "s2" ? { ...a, ...body } : a));
    return Response.json({ agents, agent: agents.at(-1) });
  });
});
afterEach(() => vi.unstubAllGlobals());

function Page() {
  const { href, pathname } = useLocation();
  where = href;
  const [, kind, id] = pathname.split("/");
  const one = { id, isNew: href.endsWith("?new=true") };
  const page: Record<string, ReactNode> = {
    agents: <AgentsPage {...one} />,
    teammates: <TeammatesPage {...one} />,
  };
  return page[kind];
}
const open = (at: string, as = person) =>
  draw(
    <SessionProvider value={{ status: "signed-in", person: as } as unknown as Session}>
      <AgentsProvider chats={[]}>
        <PanelProvider>
          <SharedProvider on={false} person="u1" team={team}>
            <FrameView
              person={as}
              frame={ready({ displayName: "Ada", inboxCount: 0 })}
              reachable
              chats={[]}
              team={team}
              onRetry={noop}
            >
              <Page />
            </FrameView>
          </SharedProvider>
        </PanelProvider>
      </AgentsProvider>
    </SessionProvider>,
    at,
  );
const main = () => document.querySelector("main") as HTMLElement;
const says = () => main().querySelector("h1")?.textContent;
const field = (name: string) =>
  document.querySelector(`[aria-label="${name}"]`) as HTMLInputElement;
const submit = () => act(async () => field("Their work email").form?.requestSubmit());

describe("Agents", () => {
  it("says who each is, and leads to a chat with them", async () => {
    await open("/agents");
    expect(says()).toContain("Atlas is your chief of staff.");
    await press("button", "Mila", main());
    expect([where, says()]).toEqual(["/agents/s1", "Mila. Invoices"]);
    await press("button", "Talk to Mila");
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=s1$/);
  });

  it("makes one with its name, its job and how it works, and shows it", async () => {
    await open("/agents");
    await press("button", "New agent", main());
    expect(where).toBe("/agents?new=true");
    await type(field("Its name"), "Lumi");
    await type(field("Job"), "Hiring");
    await type(field("How"), "Five best on Monday.");
    await act(async () => field("Its name").form?.requestSubmit());
    expect(sent).toEqual([
      'POST agents {"name":"New agent"}',
      'PATCH agents/s2 {"name":"Lumi","job":"Hiring","instructions":"Five best on Monday."}',
    ]);
    expect([where, says()]).toEqual(["/agents/s2", "Lumi. Hiring"]);
  });

  it("says why one was not made, and keeps what was written", async () => {
    await open("/agents?new=true");
    await type(field("Its name"), "Lumi");
    refuses = "too_many_agents";
    await act(async () => field("Its name").form?.requestSubmit());
    expect(document.body.textContent).toContain("That is as many agents as you can have.");
    refuses = "http_error";
    await act(async () => field("Its name").form?.requestSubmit());
    expect(document.body.textContent).toContain("Could not add it. Try again.");
    expect(field("Its name").value).toBe("Lumi");
    await press("button", "Cancel");
    expect([where, field("Its name")]).toEqual(["/agents", null]);
  });

  it("where there is room for one column alone, the card has the place of the words", async () => {
    vi.stubGlobal("innerWidth", 760);
    await open("/agents?new=true");
    expect(document.querySelector<HTMLElement>(".desk-words")?.hidden).toBe(true);
    await press("button", "Cancel");
    expect(document.querySelector<HTMLElement>(".desk-words")?.hidden).toBe(false);
  });
});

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

describe("Teammates", () => {
  it("says who each is, and lets those who may invite someone", async () => {
    await open("/teammates");
    expect(says()).toBe("Ben. Sales");
    await press("button", "Invite", main());
    await type(field("Their work email"), "maya@example.com");
    refuses = "already_member";
    await submit();
    expect(document.body.textContent).toContain("They are in your team already.");
    refuses = undefined;
    await submit();
    expect(sent.at(-1)).toBe('POST team/invitations {"email":"maya@example.com"}');
    expect(where).toBe("/teammates");
  });

  it("offers a member no invitation, by the address either", async () => {
    await open("/teammates?new=true", { ...person, role: "member" });
    expect(named("button", "Invite", main())).toBeUndefined();
    expect(field("Their work email")).toBeNull();
  });
});
