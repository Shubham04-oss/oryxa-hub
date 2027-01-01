// How the hub's mails look (docs/redesign/mails-menu-bar-notifications.md): each is one white letter with a stamp, and
// what is on it is in letters.ts. Written for mail apps: tables, every style on its element, and a sheet only for the
// dark look and for phones, which some of them leave out. No script, no font to load, and no picture from anywhere:
// those go along with the mail (`cid:`). Pure, as the stand draws them too (web/visual/mail.ts).

const safe = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[one] ?? "&#39;",
  );

const FONT =
  "font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const type = (weight: number, size: number, line: number) =>
  `margin:0;${FONT};font-weight:${weight};font-size:${size}px;line-height:${line}px`;
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

const PAGE = "#eef0f3";
const INK = "color:#1d1d1f";
const MUTE = "color:#66666c";
// Names and addresses have no room to run on in.
const BREAKS = "word-break:break-word;overflow-wrap:anywhere";

/** Which of the app's six characters an agent has. */
export type Look = 0 | 1 | 2 | 3 | 4 | 5;
/** A letter's stamp: two with a postmark, and every agent's while it waits for an answer. */
export type StampName = "oryxa" | "atlas" | `waits-${Look}` | `waits-main-${Look}`;
/** The piece of the app that lies on a letter; the last three are somebody's place in a team. */
export type Scene = "start" | "week" | "hello" | "yes" | "invite" | "admin" | "member" | "owner";
/** What goes along with a mail (email-pictures.ts). */
export type PictureName = "logo" | StampName | `agent-${Look}` | Scene | `${Scene}-dark`;
export type Postcard = {
  head: string;
  /** What matters most, in ink; the rest of the sentence is grey. */
  lead: string;
  text: string;
  /** The sign-in code, each digit on a stamp of its own. */
  code?: string;
  /** Who wrote it themselves, by a round face, and who that is. */
  signed?: { name: string; who: string };
  button?: { name: string; link: string; beside?: string };
  print?: string;
  /** Whom it is for, in two lines at most. */
  to: readonly string[];
  stamps: readonly StampName[];
  scene?: Scene;
  /** Where they turn off the mails that nothing of theirs has set off. */
  off?: string;
};

const SCENES: Record<Scene, { height: number; says: string }> = {
  start: { height: 298, says: "Help me plan my day" },
  week: { height: 332, says: "Dear Shubham, what I miss most in Oryxa is…" },
  hello: { height: 304, says: "" },
  yes: { height: 180, says: "" },
  invite: { height: 282, says: "" },
  admin: { height: 232, says: "" },
  member: { height: 232, says: "" },
  owner: { height: 232, says: "" },
};
/** Who looks over the edge of what waits for a yes: the agents on the stamps. */
const waiting = ({ scene, stamps }: Postcard) =>
  scene === "yes"
    ? stamps.map((stamp): PictureName => `agent-${Number(stamp.at(-1)) as Look}`)
    : [];
/** The pictures that a mail needs, each once. */
export const picturesOf = (card: Postcard): PictureName[] => [
  ...new Set<PictureName>([
    ...(card.stamps.includes("oryxa") ? [] : (["logo"] as const)),
    ...[...card.stamps, ...waiting(card)],
    ...(card.scene ? ([card.scene, `${card.scene}-dark`] as const) : []),
  ]),
];

// Holes in the paper, as on the website. An app that draws no gradient leaves them out.
const dots = (colour: string, size: number) =>
  `radial-gradient(circle,${colour} ${size}px,transparent ${size + 0.6}px)`;
// The edge of an airmail letter, in the logo's blue and coral: one piece of it, set side by side.
const AIRMAIL =
  "linear-gradient(125deg,#ff9d7e 0,#ff9d7e 6.3px,transparent 6.3px,transparent 17.8px,#7fd3f7 17.8px,#7fd3f7 34.2px,transparent 34.2px,transparent 45.6px,#ff9d7e 45.6px)";

// The drawing's dark look, and its phone.
const sheetOf = (card: Postcard) => `
:root{color-scheme:light dark;supported-color-schemes:light dark}
.to a,.ink a{color:inherit!important;text-decoration:none!important}
@media (max-width:520px){
.around{padding:14px 12px 24px!important}
.card{border-radius:22px!important}
.top{padding:20px 12px 0 24px!important}
.brand{font-size:${card.stamps.includes("oryxa") ? 21 : 18}px!important;line-height:30px!important}
.logo{width:30px!important;height:30px!important}
.stamp{width:${card.stamps.length > 1 ? 88 : card.stamps.some((name) => name.startsWith("waits")) ? 99 : 188}px!important;height:auto!important}
.words{padding:10px 24px 22px!important}
.title{font-size:36px!important;line-height:38px!important}
.text{font-size:17.5px!important;line-height:27px!important;margin-top:14px!important}
.press a,.press button{font-size:16px!important;padding:16px 27px!important}
.row{display:block!important;padding:0!important}
.row.last{padding-top:12px!important}
.scene{padding-top:0!important}
.scene.sits{padding-top:12px!important}
.foot{padding:18px 24px 20px!important}
.print.over,.to.over{display:block!important;width:auto!important;padding:0!important;text-align:left!important}
.to.over{padding-top:10px!important}
.end{padding:18px 12px 0!important}
.digit{width:36px!important;height:48px!important;line-height:48px!important;font-size:26px!important;border-width:3.5px!important;margin:0 5px 0 0!important}
}
@media (max-width:360px){
.digit{width:31px!important;margin-right:3px!important}
}
@media (prefers-color-scheme:dark){
.page{background-color:#121214!important}
.card,.paper{background-color:#212125!important}
.card{box-shadow:0 30px 70px rgba(0,0,0,.5)!important}
.ink{color:#f5f5f7!important}
.mute{color:#adadb5!important}
.holes{background-image:${dots("#4c4c55", 2)}!important}
.scene{background-image:${dots("#34343a", 1.2)}!important}
.day{display:none!important}
.night{display:block!important}
.button{background-color:#f5f5f7!important}
.button a,.button button{color:#1d1d1f!important}
.digit{border-color:#212125!important}
}`;

const PAPERS = ["#80defe", "#feb7d8", "#f0e084", "#84e5ca", "#c9bcff", "#ffc3ae"];
/** Each digit on a stamp of its own. Read or copied, it is still one word. */
const digits = (code: string) =>
  // Its dots have the card's colour, so they look like holes in the paper.
  `<p style="margin:28px 0 0;font-size:0;line-height:0">${[...code]
    .map(
      (digit, n) =>
        `<span class="digit" style="display:inline-block;box-sizing:content-box;width:63px;height:79px;margin:0 9px 6px 0;border:5.5px dotted #ffffff;background-color:${PAPERS[n % PAPERS.length]};${FONT};font-weight:700;font-size:41px;line-height:79px;text-align:center;color:#1d1d1f">${safe(digit)}</span>`,
    )
    .join("")}</p>`;

const signature = ({
  name,
  who,
}: NonNullable<Postcard["signed"]>) => `<table ${TABLE} style="margin-top:28px"><tr>
<td width="48" height="48" align="center" valign="middle" style="width:48px;height:48px;border-radius:24px;background-color:#f49a85;background-image:linear-gradient(145deg,#ffb7a5,#f0806b);${type(700, 19, 48)};color:#1d1d1f">${safe([...name][0]?.toUpperCase() ?? "")}</td>
<td style="padding-left:13px"><p class="ink" style="${type(600, 17, 22)};${INK}">${safe(name)}</p><p class="mute" style="${type(400, 15, 20)};${MUTE}">${safe(who)}</p></td>
</tr></table>`;

/** What to press, and a word beside it. */
const pressed = ({
  name,
  link,
  beside,
}: NonNullable<Postcard["button"]>) => `<table ${TABLE} class="press" style="margin-top:30px"><tr>
<td class="row" style="padding-right:18px"><table ${TABLE}><tr><td class="button" bgcolor="#1d1d1f" style="mso-padding-alt:18px 32px;border-radius:28px;background-color:#1d1d1f"><a href="${safe(link)}" style="display:block;${type(600, 18, 20)};letter-spacing:-.015em;padding:18px 32px;color:#ffffff;text-decoration:none">${safe(name)}</a></td></tr></table></td>
${beside ? `<td class="row last mute" style="${type(400, 15, 20)};${MUTE}">${safe(beside)}</td>` : ""}
</tr></table>`;

const picture = (name: PictureName, width: number, height: number, style = "", more = 'alt=""') =>
  `<img src="cid:${name}" width="${width}" height="${height}" ${more} style="border:0;${style}">`;
/** One has all the room there is for it, and two share it. */
const stamp = (name: StampName, n: number, { length }: readonly StampName[]) => {
  const width = name.startsWith("waits") ? 148 : 280;
  // Two overlap by the clear ground that each has around it.
  const room = `width:${width}px;max-width:${100 / length}%;height:auto${n ? ";margin-left:-16px" : ""}`;
  return picture(name, width, 174, `vertical-align:top;${room}`, 'class="stamp" alt=""');
};

/** What lies on the letter, in the look of whoever reads it. An app without the sheet shows the light one. */
function lies(card: Postcard, scene: Scene): string {
  const { height, says } = SCENES[scene];
  const whole = (name: PictureName, look: string, shown: string) =>
    picture(
      name,
      640,
      height,
      `${shown};width:100%;height:auto`,
      `class="${look}" alt="${safe(says)}"`,
    );
  const sits = waiting(card);
  return `<tr><td class="scene${sits.length ? " sits" : ""}" align="center" style="padding-top:${sits.length ? 26 : 0}px;font-size:0;line-height:0;background-image:${dots("#dcdce2", 1.2)};background-position:50% 6px;background-size:22px 22px">
${sits.length ? `<div>${sits.map((name) => picture(name, 138, 120, "width:21.56%;height:auto;vertical-align:bottom")).join("")}</div>` : ""}${whole(scene, "day", "display:block")}<!--[if !mso]><!-->${whole(`${scene}-dark`, "night", "display:none")}<!--<![endif]-->
</td></tr>`;
}

/**
 * The line that an inbox shows beside the subject, which the title only repeats. Then nothing at all, for as long as such
 * a line is: it would go on with the letter's own words, and show the sign-in code on a locked phone.
 */
const inInbox = ({ lead, text }: Postcard) =>
  `<div style="display:none;mso-hide:all;max-height:0;overflow:hidden">${safe(`${lead} ${text}`)}${"&#847;&zwnj;&nbsp;".repeat(100)}</div>`;

/** The whole mail. `pictures` is false where they could not go along: then it does without. */
export function postcardHtml(card: Postcard, title: string, pictures: boolean): string {
  const { button, print = "", scene, stamps, to, off } = card;
  // Outlook reads what stands in an `mso` remark, and no greatest width: the table there gives it the letter's own.
  // Its own stamp is the logo already.
  const logo = pictures && !stamps.includes("oryxa");
  const longest = Math.max(0, ...to.map((line) => line.length));
  // On a phone a long address stands under the small print, not beside it.
  const over = longest > 16 ? " over" : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<title>${safe(title)}</title>
<style>${sheetOf(card)}
</style>
<!--[if mso]><style>*{font-family:Arial,sans-serif!important}</style><![endif]-->
</head>
<body class="page" style="margin:0;padding:0;background-color:${PAGE}">
${inInbox(card)}
<table ${TABLE} width="100%" class="page" bgcolor="${PAGE}" style="background-color:${PAGE}">
<tr><td align="center" class="around" style="padding:40px 20px">
<!--[if mso]><table ${TABLE} width="640"><tr><td><![endif]-->
<div class="card" style="max-width:640px;overflow:hidden;border-radius:26px;background-color:#ffffff;box-shadow:0 30px 70px rgba(30,30,60,.13);text-align:left">
<table ${TABLE} width="100%" class="paper" bgcolor="#ffffff">
<tr><td height="11" style="height:11px;font-size:0;line-height:0;background-image:${AIRMAIL};background-size:68px 11px">&nbsp;</td></tr>
<tr><td class="top" style="padding:22px 28px 0 48px"><table ${TABLE} width="100%"><tr>
<td valign="top" style="padding-top:18px"><table ${TABLE}><tr>
${logo ? `<td style="padding-right:10px">${picture("logo", 38, 38, "display:block", 'class="logo" alt=""')}</td>` : ""}
<td class="brand ink" style="${type(700, stamps.includes("oryxa") ? 27 : 21, 38)};letter-spacing:-.045em;${INK}">Oryxa</td>
</tr></table></td>
<td class="stamps" align="right" valign="top" style="white-space:nowrap;font-size:0;line-height:0">${pictures ? stamps.map(stamp).join("") : ""}</td>
</tr></table></td></tr>
<tr><td class="words" style="padding:6px 48px 34px">
<h1 class="title ink" style="${type(600, 56, 57)};letter-spacing:-.05em;text-wrap:balance;${INK};${BREAKS}">${safe(card.head)}</h1>
${card.code ? digits(card.code) : ""}
<p class="text mute" style="${type(400, 21, 32)};margin-top:${card.code ? 14 : 20}px;letter-spacing:-.014em;text-wrap:pretty;${MUTE};${BREAKS}"><b class="ink" style="font-weight:600;${INK}">${safe(card.lead)}</b> ${safe(card.text)}</p>
${card.signed ? signature(card.signed) : ""}${button ? pressed(button) : ""}
</td></tr>
${pictures && scene ? lies(card, scene) : '<tr><td height="10" style="height:10px;font-size:0;line-height:0">&nbsp;</td></tr>'}
<tr><td class="holes" height="6" style="height:6px;font-size:0;line-height:0;background-image:${dots("#cdcdd4", 2)};background-size:12px 6px;background-repeat:repeat-x">&nbsp;</td></tr>
<tr><td class="foot" style="padding:22px 48px 26px"><table ${TABLE} width="100%"><tr>
<td class="print${over} mute" style="${type(400, 14.5, 21)};padding-right:24px;text-wrap:pretty;${MUTE};${BREAKS}">${safe(print)}</td>
<td class="to${over}" align="right" style="${longest > 32 ? `width:45%;${BREAKS}` : "white-space:nowrap"}">${to.map((line, n) => `<p class="${n ? "mute" : "ink"}" style="${type(n ? 400 : 500, 14.5, 21)};${n ? MUTE : INK}">${safe(line)}</p>`).join("")}</td>
</tr></table></td></tr>
</table>
</div>
<table ${TABLE} width="100%" style="max-width:640px"><tr><td class="end mute" align="left" style="${type(400, 12.5, 18)};padding:18px 48px 0;${MUTE}">Oryxa AI Private Limited${off ? ` &nbsp;·&nbsp; <a class="mute" href="${safe(off)}" style="${MUTE};text-decoration:underline">${NO_MORE}</a>` : ""}</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;
}

const NO_MORE = "No more emails like this";

/** The same as plain text, without the address, which the mail has anyway. */
export const postcardText = (card: Postcard): string => {
  const { head, code, lead, text, signed, button, print, off } = card;
  return `${[
    ...[head, code, `${lead} ${text}`, signed && `${signed.name}\n${signed.who}`],
    ...[button && `${button.name}:\n${button.link}`, button?.beside, print],
    off && `${NO_MORE}:\n${off}`,
  ]
    .filter(Boolean)
    .join("\n\n")}\n`;
};
