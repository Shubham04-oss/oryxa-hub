import assert from "node:assert/strict";
import { test } from "node:test";
import {
  codeLetter,
  invitationLetter,
  type Place,
  placeLetter,
  waitingLetter,
  welcomeLetter,
} from "#lib/letters.ts";

// docs/superpowers/specs/2027-01-01-emails-design.md, "The words".
const origin = "https://app.test";
const zone = "Asia/Kolkata";

test("the sign-in code, which its subject does not say", () => {
  const { subject, card } = codeLetter({ to: "riya@example.com", code: "417529" });
  assert.equal(subject, "Your Oryxa sign-in code");
  assert.deepEqual(card, {
    head: "Your sign-in code",
    code: "417529",
    text: "Enter it where you asked for it. It works for 10 minutes. We will never ask you for it.",
    print: "If you did not ask for it, ignore this email: nobody gets in without the code.",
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
    head: "Riya invites you to Sample Studio",
    text: "You get an agent of your own, linked to ours. It works for you alone, and asks before it changes anything.",
    signed: "Riya",
    button: { name: "Open the invitation", link: facts.link, beside: "It works for 7 days." },
    print: "If you were not expecting this invitation, you can safely ignore this email.",
    to: ["maya@example.com", "Sample Studio"],
    stamps: ["atlas"],
  });
  const bare = invitationLetter({ ...facts, organization: " \n", inviter: "", days: 1 });
  assert.equal(bare.subject, "Join a team on Oryxa");
  assert.equal(bare.card.head, "You are invited to a team");
  assert.equal(bare.card.signed, undefined);
  assert.equal(bare.card.button?.beside, "It works for 1 day.");
});

test("a welcome, with the name they gave and without one", () => {
  const facts = { organization: "Sample Studio", agent: "Atlas", origin };
  const { subject, card } = welcomeLetter({ ...facts, name: "Riya Shah" });
  assert.equal(subject, "Welcome to Oryxa");
  assert.deepEqual(card, {
    head: "Welcome, Riya",
    text: "I am Atlas, your chief of staff. Ask me for anything. I work for you alone, and ask before I change something.",
    ask: "What needs me today?",
    button: { name: "Open Oryxa", link: `${origin}/` },
    to: ["Riya", "Sample Studio"],
    stamps: ["atlas"],
  });
  const bare = welcomeLetter({ ...facts, name: "", organization: "" });
  assert.equal(bare.card.head, "Welcome");
  assert.deepEqual(bare.card.to, []);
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
    head: "Mila needs your yes",
    text: "It asked you an hour ago, and goes on once you answer. What it is about stays in the app.",
    button: { name: "Open Oryxa", link: `${origin}/inbox` },
    print: "Too many of these? Turn them off in Settings, under Notifications.",
    to: ["Riya", "Asked at 10:47"],
    stamps: ["waits-1"],
    waits: true,
  });
});

test("three that waited for ten hours, and no time zone", () => {
  const { subject, card } = waitingLetter({
    ...{ ...waiting, zone: null, agents: [mila, atlas, juno] },
    now: new Date("2026-12-31T15:20:00Z"),
  });
  assert.equal(subject, "Mila, Atlas and Juno need your yes");
  assert.equal(
    card.text,
    "They asked you 10 hours ago, and go on once you answer. What it is about stays in the app.",
  );
  assert.deepEqual(card.to, ["Riya"]);
  // No more than two find room on the card.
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
    return [subject, card.head, card.text, card.button?.name, card.button?.link, card.print];
  });
  const [team, org] = ["team", "org"].map((tab) => `${origin}/settings?tab=${tab}`);
  const ask = "Not expected? Ask Asha.";
  assert.deepEqual(all, [
    [
      "You are an admin of Sample Studio now",
      "You are an admin now",
      "Asha made you an admin of Sample Studio today at 10:50. You can invite people and remove members.",
      ...["Open Team", team, ask],
    ],
    [
      "You are a member of Sample Studio now",
      "You are a member now",
      "Asha changed your role in Sample Studio today at 10:50. Owners and admins invite and remove people.",
      ...["Open Team", team, ask],
    ],
    [
      "You own Sample Studio now",
      "You own Sample Studio now",
      "Asha made you its owner today at 10:50. You can change everything in it.",
      ...["Open Organization", org, ask],
    ],
    [
      "You own Sample Studio now",
      "You own Sample Studio now",
      "Asha handed it over to you today at 10:50. You can change everything in it.",
      ...["Open Organization", org, ask],
    ],
    [
      "You are no longer in Sample Studio",
      "You are no longer in Sample Studio",
      "Your agents there stopped today at 10:50, and you can’t sign in to it any more.",
      ...[undefined, undefined, "Ask its admin if that is a mistake."],
    ],
  ]);
  const { card } = place("admin");
  assert.deepEqual(
    [card.signed, card.to, card.stamps, card.waits],
    [...["Asha", ["Riya", "Sample Studio"], ["oryxa"], undefined]],
  );
  // The one who removed them is not named.
  assert.ok(!JSON.stringify(place("removed")).includes("Asha"));
});

test("when it was, for a mail that comes a day late and where no time zone is known", () => {
  // Past midnight in Pune, and not yet in London.
  const late = place("admin", { now: new Date("2027-01-01T18:40:00Z") }).card.text;
  assert.ok(late.startsWith("Asha made you an admin of Sample Studio on 1 January. You can"));
  const nowhere = place("removed", { zone: null }).card.text;
  assert.equal(nowhere, "Your agents there stopped, and you can’t sign in to it any more.");
});

test("without a name for whoever did it, or for the team", () => {
  const { subject, card } = place("admin", { by: "", organization: "" });
  assert.equal(subject, "You are an admin of your team now");
  assert.ok(card.text.startsWith("An owner made you an admin of your team today at 10:50."));
  assert.equal(card.print, "Not expected? Ask an owner.");
  assert.equal(card.signed, undefined);
  assert.deepEqual(card.to, ["Riya"]);
});

test("a name can end no line, so it adds no header to a mail", () => {
  const evil = "Acme\r\nBcc: all@example.com";
  for (const { subject, card } of [
    place("owner", { organization: evil, by: evil, name: evil }),
    waitingLetter({ ...waiting, name: evil, agents: [{ ...mila, name: evil }], now: new Date() }),
    welcomeLetter({ name: evil, organization: evil, agent: evil, origin }),
    invitationLetter({ to: evil, organization: evil, inviter: evil, link: origin, days: 7 }),
  ])
    assert.doesNotMatch([subject, ...Object.values(card).flat()].join(" "), /\p{Cc}/u);
});
