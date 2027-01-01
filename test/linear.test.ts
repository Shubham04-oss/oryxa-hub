// What a person, a page or a model writes is read on the one process that serves everyone, so nothing they
// write may take it time that grows faster than its length.
import assert from "node:assert/strict";
import { test } from "node:test";
import { plain } from "#lib/brief.ts";
import { stopByWord } from "#lib/job.ts";
import { ticketIn } from "#lib/ticket.ts";

const ada = { orgId: "org", personId: "ada", role: "member" } as const;
/** Each takes a few milliseconds, and took many seconds when its time grew with the square. */
async function isQuick(what: () => unknown) {
  const started = performance.now();
  await what();
  assert.ok(performance.now() - started < 500, "linear on any input");
}

test("a long message is soon known not to be the word stop", async () => {
  for (const space of [" ", "\n", "\u00a0"]) {
    await isQuick(() => stopByWord(ada, "session", `stop${space.repeat(200_000)}x`));
    await isQuick(() => stopByWord(ada, "session", `${space.repeat(200_000)}x`));
  }
});

test("a long text is soon known not to be a ticket", async () => {
  for (const filler of ["\n", "\n ", "\n\t\n", "\n```x"]) {
    await isQuick(() => ticketIn(`\`\`\`ticket\n${filler.repeat(100_000)}x`));
  }
  await isQuick(() => ticketIn(`${" ".repeat(200_000)}x`));
});

test("a line of brackets is soon without its links", async () => {
  await isQuick(() => plain("[".repeat(100_000)));
  await isQuick(() => plain("[a](".repeat(25_000)));
  assert.equal(plain("See [the plan](https://oryxa.in/plan) now"), "See the plan now");
});

test("a ticket is read with space around it and before its last line", () => {
  const ticket = { big: "08:10", under: "Mumbai 11:20" };
  for (const [fence, before, after] of [
    ["```", " \n", "\n \n"],
    ["~~~~", "", ""],
    ["```", "", "\n\n  "],
  ] as const) {
    const text = `${before}${fence}ticket \n${JSON.stringify(ticket)}\n${after}${fence}${before}`;
    assert.deepEqual(ticketIn(text), ticket);
  }
});
