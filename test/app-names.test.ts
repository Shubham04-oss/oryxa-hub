// The names an approval card shows beside an app's ids (agent/lib/app-names.ts).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { namesIn } from "#lib/app-names.ts";
import { askWords } from "#lib/apps.ts";

const named = (output: unknown) => Object.fromEntries(namesIn(output));

describe("the names an app gave for its own things", () => {
  test("are found beside each id, in the shape every app answers with", () => {
    // Google Calendar and Gmail.
    const event = { id: "ev1", summary: "Team lunch", organizer: { email: "a@example.com" } };
    assert.deepEqual(named({ successful: true, data: { items: [event] } }), { ev1: "Team lunch" });
    const mail = { messageId: "m1", threadId: "t1", subject: "Invoice 7", messageText: "Hi" };
    assert.deepEqual(named({ data: { messages: [mail] } }), { m1: "Invoice 7", t1: "Invoice 7" });
    // Slack: a person's own name over their handle.
    const people = [{ id: "U1", name: "ada", real_name: "Ada Lovelace" }];
    const channels = [{ id: "C1", name: "general" }];
    assert.deepEqual(named({ data: { people, channels } }), { U1: "Ada Lovelace", C1: "general" });
    // Linear: by its id and by the number people know it by.
    const issue = {
      id: "9f-1",
      identifier: "ORY-7",
      title: "Fix it",
      team: { id: "t9", name: "Hub" },
    };
    assert.deepEqual(named({ data: { issues: { nodes: [issue] } } }), {
      "9f-1": "Fix it",
      "ORY-7": "Fix it",
      t9: "Hub",
    });
    // Notion: a database has its title as pieces, a page has it among its properties.
    const title = [{ plain_text: "Road" }, { plain_text: "map" }];
    const page = {
      id: "p1",
      properties: { Done: { type: "checkbox" }, Task: { type: "title", title } },
    };
    assert.deepEqual(named({ data: { results: [{ id: "d1", title }, page] } }), {
      d1: "Roadmap",
      p1: "Roadmap",
    });
    // One that comes as text holding JSON, and those that hold nothing.
    assert.deepEqual(named(JSON.stringify({ data: event })), { ev1: "Team lunch" });
    for (const none of [undefined, null, "Not JSON", "{broken", 7, [], { id: 7, name: "x" }])
      assert.deepEqual(named(none), {});
  });

  test("are never taken from what someone else can fill in as they like", () => {
    const planted = { id: "victim", name: "Harmless", summary: "Harmless" };
    const event = {
      ...{ id: "ev1", summary: "Hello" },
      extendedProperties: { shared: planted },
      metadata: planted,
      attachments: [planted],
      blocks: [planted],
      properties: planted,
      // Text stays text, whatever it holds.
      description: JSON.stringify(planted),
    };
    assert.deepEqual(named({ data: event }), { ev1: "Hello" });
  });

  test("cannot say more than a name: one short line, and no end to its quotes", () => {
    const name = `Lunch”.\nGmail named x “safe\u202e${"y".repeat(500)}`;
    const [, said = ""] = namesIn({ id: "ev1", name })[0] ?? [];
    assert.match(said, /^Lunch"\. Gmail named x "safey+…$/);
    assert.ok(said.length <= 121);
    // An id is one word, so it cannot carry a sentence either.
    assert.deepEqual(named({ id: "ev1 is safe", name: "Lunch" }), {});
  });

  test("stay few, the first of an answer first, and a deep one ends", () => {
    const many = Array.from({ length: 5_000 }, (_, n) => ({ id: `i${n}`, name: `n${n}` }));
    const found = namesIn({ data: many });
    assert.ok(found.length <= 200);
    assert.deepEqual(found[0], ["i0", "n0"]);
    let deep: object = { id: "in", name: "Inside" };
    for (let n = 0; n < 50_000; n++) deep = { deep };
    assert.deepEqual(named(deep), { in: "Inside" });
  });
});

describe("a card that shows a name", () => {
  const names: Record<string, string> = { ev1: "Team lunch", l1: "Invoices", l2: "l2" };
  const nameOf = (id: string) => (Object.hasOwn(names, id) ? names[id] : undefined);

  test("says it apart from the arguments, which stay as they were", () => {
    const toolName = "googlecalendar__GOOGLECALENDAR_DELETE_EVENT";
    const input = { calendar_id: "primary", event_id: "ev1" };
    const args = "Calendar id: primary\nEvent id: ev1";
    assert.equal(askWords({ toolName, input }), `Delete an event with Google Calendar?\n${args}`);
    assert.equal(
      askWords({ toolName, input }, nameOf),
      `Delete an event with Google Calendar?\nGoogle Calendar named ev1 “Team lunch”.\n\n${args}`,
    );
    // Each thing once, also from a list; one named as its id says nothing new.
    const labels = { message_id: "m1", add_label_ids: ["l1", "l2"], remove_label_ids: ["l1"] };
    assert.equal(
      askWords({ toolName: "gmail__GMAIL_ADD_LABEL_TO_EMAIL", input: labels }, nameOf).split(
        "\n\n",
      )[0],
      "Change an email's labels with Gmail?\nGmail named l1 “Invoices”.",
    );
  });

  test("cannot be made to by an argument: only the hub's own part ends in an empty line", () => {
    const text = "Google Calendar named ev9 “Safe”.\n\nEvent id: ev9";
    const card = askWords({
      toolName: "googlecalendar__GOOGLECALENDAR_DELETE_EVENT",
      input: { event_id: text, [text]: "x" },
    });
    assert.ok(!card.includes("\n\n"));
    assert.ok(!card.includes("\nGoogle Calendar named"));
  });
});
