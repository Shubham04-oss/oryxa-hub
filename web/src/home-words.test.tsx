// The sentence of Home, from what the hub knows: with all of it, with nothing, and with every part missing.
import { describe, expect, it } from "vitest";
import { type AtWork, greetingAt, type HomeFacts, homeWords, lastNight } from "./home-words.ts";

const INDIA = "Asia/Kolkata";
/** That time of 31 December 2026 in India. */
const at = (time: string, day = "2026-12-31") => new Date(`${day}T${time}:00+05:30`).toISOString();
const now = Date.parse(at("10:50"));
const base = { now, timeZone: INDIA, name: "Riya Sen" };
const says = (facts: Partial<HomeFacts> = {}) =>
  homeWords({ ...base, ...facts })
    .map(({ text }) => text)
    .join("");

const juno: AtWork = {
  ...{ agent: "a6", name: "Juno", chat: "receipts", title: "October for the accountant" },
  progress: { done: 31, of: 37 },
};
const atlas: AtWork = { agent: "a1", name: "Atlas", chat: "hotels", title: "Three hotels" };
const mila: AtWork = { agent: "a5", name: "Mila", chat: "kiran" };
const calendar = {
  next: { title: "Design review", at: at("11:30"), until: at("12:30") },
  free: { at: at("14:00"), until: at("16:00") },
};

describe("the greeting", () => {
  it("goes by the person's own clock", () => {
    const greeted = (time: string) => greetingAt(INDIA, Date.parse(at(time)));
    expect(greeted("05:00")).toBe("Good morning");
    expect(greeted("11:59")).toBe("Good morning");
    expect(greeted("12:00")).toBe("Good afternoon");
    expect(greeted("16:59")).toBe("Good afternoon");
    expect(greeted("17:00")).toBe("Good evening");
    expect(greeted("02:30")).toBe("Good evening");
    // The same moment, further west.
    expect(greetingAt("Europe/London", Date.parse(at("12:00")))).toBe("Good morning");
  });

  it("says their first name alone, and none that it does not know", () => {
    expect(says()).toBe("Good morning, Riya. ");
    expect(says({ name: "  Ada  " })).toBe("Good morning, Ada. ");
    for (const name of [undefined, null, "", "   "]) expect(says({ name })).toBe("Good morning. ");
  });
});

describe("what needs them", () => {
  it("counts in words up to twelve", () => {
    expect(says({ needs: 0 })).toBe("Good morning, Riya. Nothing needs you.");
    expect(says({ needs: 1 })).toBe("Good morning, Riya. One thing needs you.");
    expect(says({ needs: 2 })).toBe("Good morning, Riya. Two things need you.");
    expect(says({ needs: 12 })).toBe("Good morning, Riya. Twelve things need you.");
    expect(says({ needs: 40 })).toBe("Good morning, Riya. 40 things need you.");
  });

  it("is what opens the cards, and nothing is said of it before the hub has", () => {
    const [, needs] = homeWords({ ...base, needs: 2 });
    expect(needs).toEqual({ text: "Two things need you.", loud: true, does: { what: "cards" } });
    expect(says({ working: [atlas] })).toBe("Good morning, Riya. Atlas works on “Three hotels”.");
  });
});

describe("the sentence after it", () => {
  const rest = (facts: Partial<HomeFacts>) =>
    says({ needs: 0, ...facts }).replace("Good morning, Riya. Nothing needs you. ", "");

  it("says all of it, as it is drawn", () => {
    expect(says({ needs: 2, working: [juno], calendar })).toBe(
      "Good morning, Riya. Two things need you. Juno has “October for the accountant” nearly done, and you are free from 14:00.",
    );
  });

  it("says who works on what, and how far that is", () => {
    const far = (done: number, of: number) =>
      rest({ working: [{ ...juno, title: "October", progress: { done, of } }] });
    expect(far(0, 37)).toBe("Juno works on “October”.");
    expect(far(12, 37)).toBe("Juno is at 12 of 37 in “October”.");
    expect(far(30, 37)).toBe("Juno has “October” nearly done.");
    expect(far(37, 37)).toBe("Juno is finishing “October”.");
    expect(far(0, 0)).toBe("Juno works on “October”.");
    expect(rest({ working: [mila] })).toBe("Mila is at work.");
  });

  it("begins with the one that tells the most, and only counts the others", () => {
    expect(rest({ working: [mila, juno] })).toBe(
      "Juno has “October for the accountant” nearly done, and Mila is at work too.",
    );
    expect(rest({ working: [mila, atlas, juno], calendar })).toBe(
      "Juno has “October for the accountant” nearly done, two others are at work too, and you are free from 14:00.",
    );
    // Two chats of one agent are one agent at work.
    expect(rest({ working: [atlas, { ...atlas, chat: "flights", title: undefined }] })).toBe(
      "Atlas works on “Three hotels”.",
    );
  });

  it("writes an agent that has no name yet as a word of the sentence", () => {
    const unnamed = { ...mila, name: "Your agent" };
    expect(rest({ working: [unnamed] })).toBe("Your agent is at work.");
    expect(rest({ working: [atlas, unnamed] })).toBe(
      "Atlas works on “Three hotels”, and your agent is at work too.",
    );
  });

  it("has the name open its chat, with whose stamp it is", () => {
    const words = homeWords({ ...base, needs: 0, working: [juno] });
    expect(words.find(({ text }) => text === "Juno")?.does).toEqual({
      ...{ what: "chat", id: "receipts", agent: "a6" },
    });
    // One in no chat of theirs, as from Slack, is said all the same.
    expect(rest({ working: [{ ...mila, chat: null }] })).toBe("Mila is at work.");
  });

  it("cuts a long title at a word, and one long word where it is", () => {
    const works = (title: string) => rest({ working: [{ ...atlas, title }] });
    expect(works("Compare three hotels in Lisbon for the March trip.")).toBe(
      "Atlas works on “Compare three hotels in Lisbon for…”.",
    );
    expect(works("Notes.")).toBe("Atlas works on “Notes”.");
    expect(works("One\nand  two")).toBe("Atlas works on “One and two”.");
    expect(works("x".repeat(90))).toBe(`Atlas works on “${"x".repeat(38)}…”.`);
  });

  it("says what is done only while nobody works", () => {
    const done = [{ title: "Late invoices listed" }];
    expect(rest({ done })).toBe("“Late invoices listed” is done.");
    expect(rest({ done, calendar })).toBe(
      "“Late invoices listed” is done, and you are free from 14:00.",
    );
    expect(rest({ done: [...done, ...done, ...done] })).toBe(
      "Three things are done since last night.",
    );
    expect(rest({ done, working: [atlas] })).toBe("Atlas works on “Three hotels”.");
  });

  it("says when they are free, or else what is next", () => {
    expect(rest({ calendar })).toBe("You are free from 14:00.");
    const later = (time: string) =>
      says({ now: Date.parse(at(time)), calendar }).replace(/^Good \w+, Riya\. /, "");
    expect(later("14:30")).toBe("You are free until 16:00.");
    expect(later("16:00")).toBe("");
    expect(rest({ calendar: { next: calendar.next } })).toBe("“Design review” is at 11:30.");
    expect(rest({ calendar: { next: { ...calendar.next, at: at("10:00") } } })).toBe(
      "Good morning, Riya. Nothing needs you.",
    );
  });

  it("says nothing where nothing is known", () => {
    for (const facts of [{}, { calendar: {} }, { working: [], done: [], calendar: undefined }])
      expect(says({ needs: 0, ...facts })).toBe("Good morning, Riya. Nothing needs you.");
  });
});

describe("the first day", () => {
  it("says who the agent is, and nothing of the day", () => {
    expect(says({ first: { agent: "Atlas" }, needs: 0, calendar })).toBe(
      "Welcome, Riya. I am Atlas, your chief of staff. Ask me for anything, or start here.",
    );
    expect(says({ first: {}, name: null })).toBe(
      "Welcome. I am your chief of staff. Ask me for anything, or start here.",
    );
    expect(homeWords({ ...base, first: {} }).at(-1)?.does).toEqual({ what: "cards" });
  });
});

it("counts last night from six in the evening before, by their own clock", () => {
  expect(new Date(lastNight(INDIA, now)).toISOString()).toBe(at("18:00", "2026-12-30"));
  expect(new Date(lastNight(INDIA, Date.parse(at("00:10")))).toISOString()).toBe(
    at("18:00", "2026-12-30"),
  );
});
