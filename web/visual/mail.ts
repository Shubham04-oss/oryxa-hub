// A mail as it is sent, for the stand: /visual/mail.html?mail=yes is that one alone, with its pictures in it. The
// people and the hours are the drawings' own.
import { type Postcard, postcardHtml } from "../../agent/lib/email-html.ts";
import { PICTURES } from "../../agent/lib/email-pictures.ts";
import {
  codeLetter,
  invitationLetter,
  placeLetter,
  startLetter,
  waitingLetter,
  weekLetter,
  welcomeLetter,
} from "../../agent/lib/letters.ts";

const riya = { name: "Riya", zone: "Asia/Kolkata", origin: "https://hub.example.com" };
const organization = "Sample Studio";
const off = `${riya.origin}/eve/v1/hub/letters/off?who=sample`;
const at = new Date("2026-12-31T05:20:00Z");
const asked = {
  ...{ ...riya, askedAt: new Date("2026-12-31T05:17:00Z") },
  now: new Date("2026-12-31T06:17:00Z"),
};
const long = "The Extraordinarily Long Name of Kumar, Shah, Mehta and Their Many Partners Ltd";
const unbroken = "Accountsreceivableandpayablereconciler12";

const mails: Record<string, { subject: string; card: Postcard }> = {
  code: codeLetter({ to: "riya@example.com", code: "417529" }),
  invite: invitationLetter({
    ...{ to: "maya@example.com", organization, inviter: "Riya", days: 7 },
    link: `${riya.origin}/invite?token=sample`,
  }),
  yes: waitingLetter({ ...asked, agents: [{ name: "Mila", look: 1, main: false }] }),
  hello: welcomeLetter({ ...riya, organization, agent: "Atlas" }),
  start: startLetter({ ...riya, organization, agent: "Atlas", off }),
  week: weekLetter({ ...riya, organization, off }),
  place: placeLetter({ ...riya, organization, place: "admin", by: "Asha", at, now: at }),
  member: placeLetter({ ...riya, organization, place: "member", by: "Asha", at, now: at }),
  gone: placeLetter({ ...riya, organization, place: "removed", by: "Asha", at, now: at }),
  // As long as the hub takes them.
  "long-place": placeLetter({
    ...{ ...riya, organization: long, place: "handed-over", by: unbroken, at, now: at },
  }),
  "long-yes": waitingLetter({
    ...asked,
    agents: [
      { name: unbroken, look: 1, main: false },
      { name: "An agent whose name has forty letters it", look: 0, main: true },
    ],
  }),
};

const asks = new URLSearchParams(location.search);
const { subject, card } = mails[asks.get("mail") ?? ""];
const whole = postcardHtml(card, subject, true);
// With &bare, as in an app that leaves the sheet out.
const html = (asks.has("bare") ? whole.replace(/<style>[\s\S]*<\/style>/, "") : whole).replace(
  /cid:([\w-]+)/g,
  (_, name: keyof typeof PICTURES) => `data:image/png;base64,${PICTURES[name]}`,
);
document.open();
document.write(html);
document.close();
