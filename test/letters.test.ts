import assert from "node:assert/strict";
import { test } from "node:test";
import {
  codeLetter,
  invitationLetter,
  type Place,
  placeLetter,
  startLetter,
  waitingLetter,
  weekLetter,
  welcomeLetter,
} from "#lib/letters.ts";

// docs/superpowers/specs/2027-01-01-letters-design.md, "The words".
const origin = "https://app.test";
const zone = "Asia/Kolkata";

test("the sign-in code, which its subject does not say", () => {
  const { subject, card } = codeLetter({ to: "riya@example.com", code: "417529" });
  assert.equal(subject, "Your Oryxa sign-in code");
  assert.deepEqual(card, {
    head: "Your sign-in code.",
    code: "417529",
    lead: "It works for 10 minutes.",
    text: "Enter it where you asked for it. We will never ask you for it.",
    print: "Did not ask for it? Ignore this: nobody gets in without the code.",
    to: ["riya@example.com"],
    stamps: ["oryxa"],
  });
});

test("an invitation, and one of which nobody knows who sent it or where to", () => {
  const facts = { to: "maya@example.com", link: `${origin}/invite?token=t`, days: 7 };
  const { subject, card } = invitationLetter({
    ...{ ...facts, organization: "Sample Studio", inviter: "Riya" },
  });
  assert.equal(subject, "Join Sample Studio on Oryxa");
  assert.deepEqual(card, {
    head: "Riya invites you to Sample Studio.",
    lead: "You get an agent of your own,",
    text: "linked to ours. It works for you alone, and asks before it changes anything.",
    button: { name: "Open the invitation", link: facts.link, beside: "It works for 7 days." },
    print: "Not expecting this? You can safely ignore it.",
    to: ["maya@example.com", "Sample Studio"],
    stamps: ["atlas"],
    scene: "invite",
  });
  const bare = invitationLetter({ ...facts, organization: " \n", inviter: "", days: 1 });
  assert.equal(bare.subject, "Join a team on Oryxa");
  assert.equal(bare.card.head, "You are invited to a team.");
  assert.equal(bare.card.button?.beside, "It works for 1 day.");
});

test("a welcome, with the name they gave and without one", () => {
  const facts = { organization: "Sample Studio", agent: "Atlas", origin };
  const { subject, card } = welcomeLetter({ ...facts, name: "Riya Shah" });
  assert.equal(subject, "Welcome to Oryxa");
  assert.deepEqual(card, {
    head: "Welcome, Riya.",
    lead: "I am Atlas, your chief of staff.",
    text: "Ask me for anything. I work for you alone, and ask before I change something.",
    button: { name: "Open Oryxa", link: `${origin}/` },
    print: "Questions? Just reply, and a person answers.",
    to: ["Riya", "Sample Studio"],
    stamps: ["atlas"],
    scene: "hello",
  });
  const bare = welcomeLetter({ ...facts, name: "", organization: "" });
  assert.equal(bare.card.head, "Welcome.");
  assert.deepEqual(bare.card.to, []);
});

test("a hand for somebody who has asked nothing, and the note after a week", () => {
  const facts = { name: "Riya Shah", organization: "Sample Studio", off: `${origin}/off` };
  const start = startLetter({ ...facts, agent: "Atlas", origin });
  assert.equal(start.subject, "Start with one thing");
  assert.deepEqual(start.card, {
    head: "Start with one thing.",
    lead: "The first question is the hardest.",
    text: "So here is an easy one. Tell me what is on today, and I sort out what comes first.",
    button: { name: "Ask Atlas", link: `${origin}/` },
    print: "Stuck? Just reply, and a person answers.",
    off: facts.off,
    to: ["Riya", "Sample Studio"],
    stamps: ["atlas"],
    scene: "start",
  });
  const week = weekLetter(facts);
  assert.equal(week.subject, "How is it going, Riya?");
  assert.deepEqual(week.card, {
    head: "How is it going, Riya?",
    lead: "You have had Oryxa for a week.",
    text: "What works for you, and what is missing? Just reply to this. I read every answer myself.",
    signed: { name: "Shubham", who: "I make Oryxa" },
    print: "Not now? That is fine.",
    off: facts.off,
    to: ["Riya", "Sample Studio"],
    stamps: ["oryxa"],
    scene: "week",
  });
  assert.equal(weekLetter({ ...facts, name: "" }).subject, "How is it going?");
});

const mila = { name: "Mila", look: 1, main: false } as const;
const atlas = { name: "Atlas", look: 0, main: true } as const;
const juno = { name: "Juno", look: 2, main: false } as const;
const waiting = {
  ...{ name: "Riya", zone, origin },
  askedAt: new Date("2026-12-31T05:17:00Z"),
};

test("one agent that waits", () => {
  const { subject, card } = waitingLetter({
    ...{ ...waiting, agents: [mila], now: new Date("2026-12-31T06:17:00Z") },
  });
  assert.equal(subject, "Mila needs your yes");
  assert.deepEqual(card, {
    head: "Mila needs your yes.",
    lead: "It asked you an hour ago,",
    text: "and goes on once you answer. What it is about stays in the app.",
    button: { name: "Open Oryxa", link: `${origin}/inbox` },
    print: "Too many of these? Turn them off in Settings, under Notifications.",
    to: ["Riya", "Asked at 10:47"],
    stamps: ["waits-1"],
    scene: "yes",
  });
});

test("three that waited for ten hours, and no time zone", () => {
  const { subject, card } = waitingLetter({
    ...{ ...waiting, zone: null, agents: [mila, atlas, juno] },
    now: new Date("2026-12-31T15:20:00Z"),
  });
  assert.equal(subject, "Mila, Atlas and Juno need your yes");
  assert.equal(
    `${card.lead} ${card.text}`,
    "They asked you 10 hours ago, and go on once you answer. What it is about stays in the app.",
  );
  assert.deepEqual(card.to, ["Riya"]);
  // No more than two find room on the letter.
  assert.deepEqual(card.stamps, ["waits-1", "waits-main-0"]);
});

const place = (kind: Place, more: object = {}) =>
  placeLetter({
    ...{ name: "Riya", organization: "Sample Studio", place: kind, by: "Asha", zone, origin },
    ...{ at: new Date("2027-01-01T05:20:00Z"), now: new Date("2027-01-01T05:20:09Z") },
    ...more,
  });

test("each change of somebody's place in a team", () => {
  const all = (["admin", "member", "owner", "handed-over", "removed"] as const).map((kind) => {
    const { subject, card } = place(kind);
    const words = `${card.lead} ${card.text}`;
    const { button, print, scene } = card;
    return [subject, card.head, words, button?.name, button?.link, print, scene];
  });
  const [team, org] = ["team", "org"].map((tab) => `${origin}/settings?tab=${tab}`);
  const ask = "Not expected? Ask Asha.";
  assert.deepEqual(all, [
    [
      "You are an admin of Sample Studio now",
      "You are an admin now.",
      "Asha made you an admin of Sample Studio today at 10:50. You can invite people and remove members.",
      ...["Open Team", team, ask, "admin"],
    ],
    [
      "You are a member of Sample Studio now",
      "You are a member now.",
      "Asha changed your role in Sample Studio today at 10:50. Owners and admins invite and remove people.",
      ...["Open Team", team, ask, "member"],
    ],
    [
      "You own Sample Studio now",
      "You own Sample Studio now.",
      "Asha made you its owner today at 10:50. You can change everything in it.",
      ...["Open Organization", org, ask, "owner"],
    ],
    [
      "You own Sample Studio now",
      "You own Sample Studio now.",
      "Asha handed it over to you today at 10:50. You can change everything in it.",
      ...["Open Organization", org, ask, "owner"],
    ],
    [
      "You are no longer in Sample Studio",
      "You are no longer in Sample Studio.",
      "Your agents there stopped today at 10:50, and you can’t sign in to it any more.",
      ...[undefined, undefined, "Ask its admin if that is a mistake.", undefined],
    ],
  ]);
  const { card } = place("admin");
  assert.deepEqual(
    [card.lead, card.to, card.stamps],
    ["Asha made you an admin of Sample Studio", ["Riya", "Sample Studio"], ["oryxa"]],
  );
  // The one who removed them is not named.
  assert.ok(!JSON.stringify(place("removed")).includes("Asha"));
});

test("when it was, for a mail that comes a day late and where no time zone is known", () => {
  // Past midnight in Pune, and not yet in London.
  const said = ({ card }: ReturnType<typeof place>) => `${card.lead} ${card.text}`;
  const late = said(place("admin", { now: new Date("2027-01-01T18:40:00Z") }));
  assert.ok(late.startsWith("Asha made you an admin of Sample Studio on 1 January. You can"));
  assert.equal(
    said(place("admin", { zone: null })),
    "Asha made you an admin of Sample Studio. You can invite people and remove members.",
  );
  assert.equal(
    said(place("removed", { zone: null })),
    "Your agents there stopped, and you can’t sign in to it any more.",
  );
});

test("without a name for whoever did it, or for the team", () => {
  const { subject, card } = place("admin", { by: "", organization: "" });
  assert.equal(subject, "You are an admin of your team now");
  assert.equal(card.lead, "An owner made you an admin of your team");
  assert.equal(card.print, "Not expected? Ask an owner.");
  assert.deepEqual(card.to, ["Riya"]);
});

test("a name can end no line, so it adds no header to a mail", () => {
  const evil = "Acme\r\nBcc: all@example.com";
  for (const { subject, card } of [
    place("owner", { organization: evil, by: evil, name: evil }),
    waitingLetter({ ...waiting, name: evil, agents: [{ ...mila, name: evil }], now: new Date() }),
    welcomeLetter({ name: evil, organization: evil, agent: evil, origin }),
    startLetter({ name: evil, organization: evil, agent: evil, origin, off: origin }),
    weekLetter({ name: evil, organization: evil, off: origin }),
    invitationLetter({ to: evil, organization: evil, inviter: evil, link: origin, days: 7 }),
  ])
    assert.doesNotMatch([subject, ...Object.values(card).flat()].join(" "), /\p{Cc}/u);
});
