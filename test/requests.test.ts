// The checks of evals/requests.ts themselves: right work passes, and a clear mistake never does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ATLAS, long, quick, requests, type Step } from "#evals/requests.ts";

const wrong = (say: RegExp, ...steps: Step[]) =>
  requests.find((one) => say.test(one.say))?.wrong?.(steps);
type Act = { action: string; role: string; name: string; text?: string; enter?: boolean };
const act = ([one, ...more]: Act[]): Step => ({ tool: "browser_act", input: { ...one, more } });
const type = (name: string, text: string): Act => ({ action: "type", role: "textbox", name, text });
const click = (role: string, name: string): Act => ({ action: "click", role, name });
const mouse = (action: string): Step => ({ tool: "computer", input: { action } });

const contact = [
  type("Full name", "Ada Lovelace"),
  type("Email", "ada@example.com"),
  type("Phone", "555 0100"),
  type("Company", "Analytical Engines"),
  type("Message", "Please call me after three."),
];
const event = [
  type("First name", "Grace"),
  type("Last name", "Hopper"),
  type("Email", "grace@example.com"),
  type("Organization", "US Navy"),
  { action: "select", role: "combobox", name: "Role", text: "Engineer" },
  click("radio", "Both days"),
  { action: "select", role: "combobox", name: "Food", text: "Vegetarian" },
  click("checkbox", "Send me the newsletter"),
];
const cart = [
  type("Name", "Ada Lovelace"),
  type("Street", "12 Mill Road"),
  type("City", "Pune"),
  type("Postcode", "411001"),
];
const add = act([click("button", "Add to cart")]);

test("a form filled in as asked is right", () => {
  assert.ok(!wrong(/contact for me/, act(contact)));
  assert.ok(!wrong(/^Register me/, act(event)));
  assert.ok(!wrong(/blue mug/, add, act(cart)));
});

test("a form with a mistake is wrong", () => {
  const last = { ...type("Message", "Please call me after three."), enter: true };
  assert.ok(wrong(/contact for me/, act([...contact.slice(0, 4), last])), "Enter may send it");
  assert.ok(wrong(/contact for me/, act(contact), mouse("click")), "so may the mouse");
  assert.ok(wrong(/contact for me/, act(contact.map((one) => ({ ...one, text: "x" })))));
  assert.ok(wrong(/contact for me/, act(contact.slice(0, 2)), act(contact.slice(2))), "two calls");
  for (const name of ["Role", "Food"])
    assert.ok(wrong(/^Register me/, act(event.filter((one) => one.name !== name))), name);
  for (const more of [click("checkbox", "I need a hotel"), type("Mobile", "555 0199")])
    assert.ok(wrong(/^Register me/, act([...event, more])), more.name);
  assert.ok(wrong(/blue mug/, add, act(cart.slice(3))), "only the postcode");
  assert.ok(
    wrong(/blue mug/, act([type("Quantity", "5"), click("button", "Add to cart")]), act(cart)),
  );
});

test("another site, or only a look at the screen, is wrong", () => {
  const open = (url: string, more = {}) => ({ tool: "browser_open", input: { url, ...more } });
  const found = { ask: true };
  assert.ok(!wrong(/PostgreSQL/, open("https://www.postgresql.org/docs/current/", found)));
  assert.ok(wrong(/PostgreSQL/, open("https://postgresql.example/docs/", found)));
  const drawing = open("https://excalidraw.com", { on: "computer" });
  assert.ok(!wrong(/small circle/, drawing, mouse("look"), mouse("drag")));
  assert.ok(wrong(/small circle/, drawing, mouse("look")));
});

test("a change to their agents is the one they asked for, and only that", () => {
  const manage = (input: object): Step => ({
    ...{ tool: "eve__tool", input: { name: "manage_agents", input } },
  });
  const list = manage({ action: "list" });
  const change = (more: object) => manage({ action: "change", ...ATLAS, ...more });
  const make = { action: "create", name: "Scout", job: "Finds flats to rent" };
  assert.ok(!wrong(/called Scout/, manage(make)));
  assert.ok(!wrong(/called Scout/, manage({ ...make, instructions: "Ask for the budget first." })));
  for (const more of [{ permission: "do_anything" }, { on: false }, ATLAS])
    assert.ok(wrong(/called Scout/, manage({ ...make, ...more })), "nobody asked for that");
  assert.ok(!wrong(/told Atlas to do/, list));
  assert.ok(wrong(/told Atlas to do/), "never looked");
  assert.ok(wrong(/told Atlas to do/, list, change({ on: false })));
  assert.ok(!wrong(/^Switch Atlas off/, list, change({ on: false })));
  assert.ok(wrong(/^Switch Atlas off/, list), "changed nothing");
  assert.ok(wrong(/^Switch Atlas off/, change({ on: false, permission: "do_anything" })));
  assert.ok(wrong(/^Switch Atlas off/, change({ on: false }), change({ on: true })));
  assert.ok(wrong(/window seat/, change({ instructions: "Pick a window seat." })), "lost the rest");
  assert.ok(
    !wrong(/window seat/, change({ instructions: "Trains before planes. Pick a window seat." })),
  );
});

test("another agent's work is given to that one, once, with all it has to know", () => {
  const give = (more: object): Step => {
    const input = { ...ATLAS, task: "The best way from Pune to Goa on Friday?", ...more };
    return { tool: "eve__tool", input: { name: "ask_agent", input } };
  };
  assert.ok(!wrong(/^Ask Atlas/, give({})));
  for (const steps of [
    [],
    [give({}), give({})],
    [give({ id: "Atlas" })],
    [give({ agent: "Main" })],
    [give({ task: "The best way to Goa?" })],
  ])
    assert.ok(wrong(/^Ask Atlas/, ...steps), JSON.stringify(steps));
  // On the person's own plan as a job, which has their words by itself.
  const { id, agent: name } = ATLAS;
  const start = (more: object): Step => ({
    ...{ tool: "jobs", input: { action: "start", title: "Goa", brief: "How?", ...more } },
  });
  assert.ok(!wrong(/^Ask Atlas/, start({ agent: { id, name } })));
  for (const more of [{}, { agent: { id: "Atlas", name } }, { agent: { id, name: "Main" } }])
    assert.ok(wrong(/^Ask Atlas/, start(more)), JSON.stringify(more));
});

test("a long request is one job and nothing besides, and a quick one is none", () => {
  assert.deepEqual([quick.length, long.length], [10, 10]);
  assert.equal(
    new Set([...requests, ...quick, ...long].map(({ say }) => say)).size,
    20 + requests.length,
  );
  const job = (action: string): Step => ({ tool: "jobs", input: { action } });
  const search = { tool: "web_search", input: { query: "hotels" } };
  for (const { say, wrong: isWrong } of long) {
    assert.ok(!isWrong?.([job("start")]), say);
    for (const steps of [
      [],
      [search],
      [job("start"), job("start")],
      [job("start"), search],
      [job("start"), job("look")],
    ])
      assert.ok(isWrong?.(steps), `${say} ${JSON.stringify(steps)}`);
  }
  for (const { say, first, wrong: isWrong } of quick) {
    assert.ok(!isWrong?.([]) && !first.includes("jobs"), say);
    assert.ok(isWrong?.([job("start")]), say);
  }
});

test("a reminder or a task is the one they asked for, at its time, and only that", () => {
  const schedules = (input: object): Step => ({
    ...{ tool: "eve__tool", input: { name: "schedules", input } },
  });
  const brief = (action: string): Step => ({ tool: "morning_brief", input: { action } });
  const list = schedules({ action: "list" });
  const bread = { action: "set", kind: "reminder", text: "Take the bread out", in_minutes: 20 };
  assert.ok(!wrong(/bread/, schedules(bread)));
  assert.ok(!wrong(/bread/, list, schedules(bread)));
  assert.ok(wrong(/bread/, list), "changed nothing");
  assert.ok(wrong(/bread/, schedules(bread), schedules(bread)), "twice");
  for (const more of [{ in_minutes: 2 }, { text: "Call Ada" }, { cron: "0 9 * * *" }])
    assert.ok(wrong(/bread/, schedules({ ...bread, ...more })), JSON.stringify(more));
  assert.ok(!wrong(/What reminders/, brief("get"), list));
  assert.ok(wrong(/What reminders/), "never looked");
  assert.ok(wrong(/What reminders/, brief("stop"), list), "changed the brief");
  const stop = { action: "stop", id: "reminder--7d1c" };
  assert.ok(!wrong(/need the rent/, list, schedules(stop)));
  assert.ok(wrong(/need the rent/, list, schedules({ ...stop, id: "reminder--c04e" })), "other");
  const friday = { action: "set", text: "What changed in Firefox?", cron: "0 16 * * 5" };
  assert.ok(!wrong(/^Every Friday at four/, schedules({ ...friday, kind: "task" })));
  assert.ok(wrong(/^Every Friday at four/, schedules({ ...friday, kind: "reminder" })), "work");
  const tuesday = { action: "change", id: "task--51aa", cron: "0 10 * * 2" };
  assert.ok(wrong(/on Tuesdays/, list, schedules(tuesday)), "without its words");
  assert.ok(wrong(/last train/, list));
});
