// What the hub tells that a page draws in a way of its own: tickets beside a question's choices, and the
// mails of a reply. No page here, so nothing of how they look.
import { describe, expect, it } from "vitest";
import { capabilitiesText, DRAWS } from "../../../agent/lib/about.ts";
import { chatHeaders } from "./chats.ts";
import { withTickets } from "./inbox.ts";
import { mailsIn, saysOf } from "./mails.ts";

describe("a choice's ticket", () => {
  const ticket = { over: "Friday, 1 January", big: "08:10", price: "₹1,240" };
  const options = [
    { id: "The 08:10", label: "The 08:10", description: "Direct." },
    { id: "The 09:35", label: "The 09:35", description: "One change." },
  ];

  it("is read from the call that asked, for the choice of that name", () => {
    const given = [{ label: "The 08:10", description: "Direct.", ticket }, { label: "The 09:35" }];
    const input = { question: "Which one?", options: given };
    expect(withTickets(options, { name: "ask_question", input })).toEqual([
      { ...options[0], ticket },
      options[1],
    ]);
  });

  it("stays as the Inbox has it, and any other question is as it was", () => {
    const kept = [{ ...options[0], ticket }, options[1]];
    // An item of the Inbox has no input of its call.
    expect(withTickets(kept, { name: "ask_question" })).toEqual(kept);
    expect(withTickets(options, { name: "mac_prompt", input: { options: [ticket] } })).toBe(
      options,
    );
    expect(withTickets(options)).toBe(options);
  });
});

describe("a mail block", () => {
  const loft = { from: "Loft Works", needs: "They hold the corner room for you", do: "answer" };

  it("is read as the agent is told to write it, where Gmail is connected", () => {
    const about = (name: string, draws: readonly string[] = DRAWS) =>
      capabilitiesText({
        ...{ tools: [], connected: [{ name, description: "" }], connectable: [] },
        draws,
      });
    const example = /^- Mail that needs them: .*?`(\{.*\})`/m.exec(about("Gmail"))?.[1] ?? "";
    expect(mailsIn(example)).toEqual({
      mails: [
        {
          ...{ from: "Loft Works", at: "10:42", act: "answer", by: "Until noon" },
          address: "hello@loftworks.example",
          needs: "They hold the corner room for you",
        },
      ],
      rest: { count: 14, what: "Nine newsletters, three receipts and two notes" },
    });
    expect(about("Slack")).not.toContain("`mail`");
    expect(about("Gmail", ["ticket"])).not.toContain("`mail`");
  });

  it("is one of all those that an agent can be told of, and this page says that it draws them", () => {
    expect(chatHeaders("c1")).toEqual({
      ...{ "x-oryxa-chat": "c1", "x-oryxa-draws": DRAWS.join(", ") },
    });
  });

  it("says in the message box what a click is for", () => {
    const [answer, look] =
      mailsIn(JSON.stringify({ mails: [loft, { ...loft, from: "Asha", do: "pay" }] }))?.mails ?? [];
    expect(saysOf(answer)).toBe("Tell Loft Works ");
    // Anything but an answer only looks.
    expect(saysOf(look)).toBe("Show me the mail from Asha");
  });

  it("keeps one line of plain text of each, and no mail that says too little", () => {
    const read = mailsIn(
      JSON.stringify({
        mails: [
          { ...loft, from: "A\n\u0007B", needs: "x".repeat(500), at: 1042, by: null, href: "x" },
          { from: "Nobody" },
          { needs: "Nothing" },
          "a mail",
        ],
        rest: "14",
      }),
    );
    expect(read).toEqual({
      mails: [{ from: "A B", needs: `${"x".repeat(119)}…`, at: "1042", act: "answer" }],
    });
  });

  it("shows six, and counts the others among those that can wait", () => {
    const mails = Array(8).fill(loft);
    expect(mailsIn(JSON.stringify({ mails }))?.rest).toEqual({ count: 2, what: "" });
    const { mails: shown, rest } =
      mailsIn(JSON.stringify({ mails, rest: 14, about: "News" })) ?? {};
    expect([shown?.length, rest]).toEqual([6, { count: 16, what: "News" }]);
  });

  it("is nothing where it is not whole, or has no mail: the page then shows its text", () => {
    for (const raw of ["", '{"mails":[', "null", "[]", '{"mails":{}}', '{"mails":[],"rest":3}'])
      expect(mailsIn(raw)).toBeUndefined();
  });
});
