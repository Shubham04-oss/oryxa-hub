// How the hub's mails look (docs/redesign/mails-menu-bar-notifications.md): each is one whole postcard, and what is
// on it is in letters.ts. Written for mail apps: tables, every style on its element, and a sheet only for the dark
// look and for phones, which some of them leave out. No script, no font to load, and no picture from anywhere:
// those go along with the mail (`cid:`). Pure, as the stand draws them too (web/visual/mails.tsx).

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

const PAGE = "#f5f5f6";
const INK = "color:#1d1d1f";
const SOFT = "color:#3f3f44";
const MUTE = "color:#66666c";
// Names and addresses have no room to run on in.
const BREAKS = "word-break:break-word;overflow-wrap:anywhere";

/** Which of the app's six characters an agent has. */
export type Look = 0 | 1 | 2 | 3 | 4 | 5;
/** What goes along with a mail (email-pictures.ts): two with a postmark, and every agent with its hand up. */
export type PictureName = "comet" | "atlas" | "oryxa" | `waits-${Look}` | `waits-main-${Look}`;
export type Postcard = {
  head: string;
  text: string;
  /** The sign-in code, each digit on a stamp of its own. */
  code?: string;
  /** Something to ask first, as a bubble. */
  ask?: string;
  /** Who wrote it, by a round face. */
  signed?: string;
  button?: { name: string; link: string; beside?: string };
  print?: string;
  /** Whom it is for, in two lines at most. */
  to: readonly string[];
  stamps: readonly PictureName[];
  /** Nothing has happened yet: a dashed edge. */
  waits?: true;
};

// How many lines the small print takes, from its length: the card keeps the shape of a postcard by it, as a mail app
// lets nothing grow to fill one.
// ponytail: counted by letters, so it may be out by a line in a wide script. Nothing is cut off then.
const linesOf = (print = "", letters: number) => Math.max(1, Math.ceil(print.length / letters));

// The drawing's dark look, its lines and edges as they come out over what is behind them.
const sheetOf = (card: Postcard) => `
:root{color-scheme:light dark;supported-color-schemes:light dark}
.to a,.ink a{color:inherit!important;text-decoration:none!important}
@media (max-width:520px){
.around{padding:16px 14px!important}
.card{padding:22px 20px 18px!important}
.part{display:block!important;width:auto!important;height:auto!important;padding:0!important;border:0!important}
.words{min-width:0!important;padding-top:28px!important}
.title{font-size:27px!important;line-height:32px!important}
.fill{height:${376 - 18 * linesOf(card.print, 31)}px!important}
.side,.side tbody{display:block!important;width:auto!important;height:auto!important;overflow:hidden}
.side tr{display:block;float:left;width:142px;max-width:calc(100% - 132px)}
.side tr.sent{float:right;width:auto;max-width:none}
.side td{display:block!important;height:auto!important}
.stamp{width:auto!important;height:${card.stamps.length > 1 ? 75 : 88}px!important}
.to{padding-top:4px!important}
.row{display:block!important;padding:0 0 10px!important}
.row.last{padding:0!important}
.foot{margin-top:22px!important}
.print{padding-right:16px!important}
.digit{width:34px!important;height:42px!important;line-height:42px!important;font-size:21px!important;border-width:3px!important;margin-right:4px!important}
}
@media (max-width:350px){
.digit{width:31px!important;margin-right:3px!important}
}
@media (prefers-color-scheme:dark){
.page{background-color:#1b1b1e!important}
.card{background-color:#27272b!important;border-color:${card.waits ? "#adadb5" : "#47474b"}!important;box-shadow:0 10px 34px rgba(0,0,0,.4)!important}
.ink{color:#f5f5f7!important}
.soft{color:#d2d2d7!important}
.mute{color:#adadb5!important}
.line{border-color:#414145!important}
.bubble{background-color:#36363c!important}
.button{background-color:#f5f5f7!important}
.button a{color:#1d1d1f!important}
.digit{border-color:#27272b!important}
.comet{filter:brightness(1.7)}
}`;

const PAPERS = ["#80defe", "#feb7d8", "#f0e084", "#84e5ca", "#c9bcff", "#ffc3ae"];
/** Each digit on a stamp of its own. Read or copied, it is still one word. */
const digits = (code: string) =>
  // Its dots have the card's colour, so they look like holes in the paper.
  `<p style="margin:20px 0 0;font-size:0;line-height:0;white-space:nowrap">${[...code]
    .map(
      (digit, n) =>
        `<span class="digit" style="display:inline-block;box-sizing:content-box;width:46px;height:56px;margin-right:5px;border:4px dotted #ffffff;background-color:${PAPERS[n % PAPERS.length]};${FONT};font-weight:700;font-size:27px;line-height:56px;text-align:center;color:#1d1d1f">${safe(digit)}</span>`,
    )
    .join("")}</p>`;

const ASK_FIRST = "Something to ask first";
const bubble = (
  ask: string,
) => `<p class="mute" style="${type(400, 13.5, 19)};margin-top:22px;${MUTE}">${ASK_FIRST}</p>
<table ${TABLE} style="margin-top:7px"><tr><td class="bubble ink" style="padding:10px 16px;border-radius:20px 20px 20px 5px;background-color:#e5e5e9;${type(400, 15, 22)};${INK}">${safe(ask)}</td></tr></table>`;

// ponytail: everybody's face is the one colour here; the app's goes by who else is in the team.
const signature = (name: string) => `<table ${TABLE} style="margin-top:20px"><tr>
<td width="36" height="36" align="center" valign="middle" style="width:36px;height:36px;border-radius:18px;background-color:#f49a85;background-image:linear-gradient(145deg,#ffb7a5,#f0806b);${type(700, 15, 36)};color:#1d1d1f">${safe([...name][0]?.toUpperCase() ?? "")}</td>
<td class="ink" style="padding-left:11px;${type(600, 14, 19)};${INK};${BREAKS}">${safe(name)}</td>
</tr></table>`;

/** What to press, and a word beside it. */
const pressed = ({ name, link, beside }: NonNullable<Postcard["button"]>) => `<table ${TABLE}><tr>
<td class="row${beside ? "" : " last"}" style="padding-right:16px"><table ${TABLE}><tr><td class="button" bgcolor="#1d1d1f" style="border-radius:24px;background-color:#1d1d1f"><a href="${safe(link)}" style="display:block;${type(600, 15, 20)};padding:14px 22px;color:#ffffff;text-decoration:none">${safe(name)}</a></td></tr></table></td>
${beside ? `<td class="row last mute" style="${type(400, 13.5, 19)};${MUTE}">${safe(beside)}</td>` : ""}
</tr></table>`;

/** How large a stamp is there: one with a postmark is as high as one without, and two share the room. */
function picture(name: PictureName, stamps: number): string {
  const [width, height] = stamps > 1 ? [79, 93] : name.startsWith("waits") ? [97, 114] : [162, 114];
  // Its shadow is in the picture, and lies over the edge.
  return `<img class="stamp" src="cid:${name}" width="${width}" height="${height}" alt="" style="border:0;vertical-align:top;margin:-1px -3px 0 ${stamps > 1 ? 6 : 0}px">`;
}

/** The whole mail. `pictures` is false where they could not go along: then it does without. */
export function postcardHtml(card: Postcard, title: string, pictures: boolean): string {
  const { button, print = "", stamps, to } = card;
  const height = 347 - 18 * linesOf(print, 70);
  const line = (text: string, n: number) =>
    `<div class="line ink" style="border-bottom:1px solid #e6e6e6;${type(500, 13, 18)};padding:${n ? 8 : 0}px 0 4px;${INK};${BREAKS}">${safe(text)}</div>`;
  // From right to left, so that on a phone, one part under the other, the stamp comes first. An app that leaves out the
  // sheet keeps them beside each other: then the words have room for a word at least.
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
</head>
<body class="page" style="margin:0;padding:0;background-color:${PAGE}">
<table ${TABLE} width="100%" class="page" bgcolor="${PAGE}" style="background-color:${PAGE}">
<tr><td align="center" class="around" style="padding:44px 20px">
<table ${TABLE} width="680" class="card" bgcolor="#ffffff" style="box-sizing:border-box;width:100%;max-width:680px;border-collapse:separate;border:1.5px ${card.waits ? "dashed #66666c" : "solid #ebebeb"};border-radius:24px;background-color:#ffffff;box-shadow:0 10px 34px rgba(0,0,0,.12);padding:36px 34px 22px 40px">
<tr><td align="left">
<table ${TABLE} width="100%" dir="rtl"><tr>
<td class="part line" dir="ltr" width="161" height="${height}" valign="top" style="width:161px;padding-left:28px;border-left:1px solid #e6e6e6">
<table ${TABLE} width="100%" height="100%" class="side" style="height:100%">
<tr class="sent"><td align="right" valign="top" style="white-space:nowrap;font-size:0;line-height:0">${pictures ? stamps.map((name) => picture(name, stamps.length)).join("") : ""}</td></tr>
<tr><td class="to" valign="bottom">${to.map(line).join("")}</td></tr>
</table>
</td>
<td class="part words" dir="ltr" height="${height}" valign="top" style="height:${height}px;min-width:186px;padding-right:32px">
<table ${TABLE} width="100%" height="100%" class="fill" style="height:100%">
<tr><td valign="top">
<h1 class="title ink" style="${type(700, 36, 42)};letter-spacing:-.04em;text-wrap:balance;${INK};${BREAKS}">${safe(card.head)}</h1>
${card.code ? digits(card.code) : ""}
<p class="soft" style="${type(400, 16, 25)};margin-top:${card.code ? 20 : 13}px;text-wrap:pretty;${SOFT};${BREAKS}">${safe(card.text)}</p>
${card.ask ? bubble(card.ask) : ""}${card.signed ? signature(card.signed) : ""}
</td></tr>
${button ? `<tr><td valign="bottom" style="padding-top:28px">${pressed(button)}</td></tr>` : ""}
</table>
</td>
</tr></table>
<table ${TABLE} width="100%" class="foot" style="margin-top:24px"><tr>
<td class="print mute" valign="bottom" style="${type(400, 12.5, 18)};padding-right:140px;text-wrap:pretty;${MUTE};${BREAKS}">${safe(print)}</td>
<td align="right" valign="bottom" width="60" style="white-space:nowrap"><table ${TABLE}><tr>
${pictures ? '<td style="padding-right:7px"><img class="comet" src="cid:comet" width="15" height="15" alt="" style="display:block;border:0"></td>' : ""}
<td class="mute" style="${type(400, 12.5, 18)};${MUTE}">Oryxa</td>
</tr></table></td>
</tr></table>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
}

/** The same as plain text, without the address, which the mail has anyway. */
export const postcardText = ({ head, code, text, ask, button, print }: Postcard): string =>
  `${[
    ...[head, code, text, ask && `${ASK_FIRST}\n${ask}`],
    ...[button && `${button.name}:\n${button.link}`, button?.beside, print],
  ]
    .filter(Boolean)
    .join("\n\n")}\n`;
