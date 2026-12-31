// How the hub's mails look (docs/redesign/mails-menu-bar-notifications.md). Written for mail apps: tables, every
// style on its element, and a sheet only for the dark look and for phones, which some of them leave out. No
// script, no font to load, and no picture from anywhere: those go along with the mail (`cid:`).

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

// The drawing's dark look, its lines and edges as they come out over what is behind them.
const SHEET = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
.to a,.ink a{color:inherit!important;text-decoration:none!important}
@media (max-width:520px){
.around{padding:24px 20px!important}
.card{padding:22px 20px!important}
.part{display:block!important;width:auto!important;height:auto!important;padding:0!important;border:0!important}
.words{padding-top:19px!important}
.title{font-size:25px!important;line-height:30px!important}
.side,.side tbody{display:block!important;width:auto!important;height:auto!important;overflow:hidden}
.side tr{display:block;float:left;max-width:calc(100% - 120px)}
.side tr.sent{float:right}
.side td{display:block!important;height:auto!important}
.to{padding-top:4px!important}
.row{display:block!important;padding:0 0 14px!important}
.row.last{padding:0!important}
.digit{width:37px!important;height:45px!important;line-height:45px!important;font-size:22px!important;border-width:3px!important;margin-right:3px!important}
}
@media (prefers-color-scheme:dark){
.page{background-color:#1b1b1e!important}
.card{background-color:#27272b!important;border-color:#47474b!important;box-shadow:0 10px 34px rgba(0,0,0,.4)!important}
.ink{color:#f5f5f7!important}
.soft{color:#d2d2d7!important}
.mute{color:#adadb5!important}
.line{border-color:#414145!important}
.button{background-color:#f5f5f7!important}
.button a{color:#1d1d1f!important}
.digit{border-color:#1b1b1e!important}
.comet{filter:brightness(1.7)}
}`;

/** The whole mail. `pictures` is false where they could not go along: then it does without. */
const page = (title: string, content: string, pictures: boolean) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<title>${safe(title)}</title>
<style>${SHEET}
</style>
</head>
<body class="page" style="margin:0;padding:0;background-color:${PAGE}">
<table ${TABLE} width="100%" class="page" bgcolor="${PAGE}" style="background-color:${PAGE}">
<tr><td align="center" class="around" style="padding:44px 20px">
<table ${TABLE} width="620" style="width:100%;max-width:620px">
<tr><td align="left">
${content}
<table ${TABLE} style="margin-top:26px"><tr>
${pictures ? '<td style="padding-right:8px"><img class="comet" src="cid:comet" width="16" height="16" alt="" style="display:block;border:0"></td>' : ""}
<td class="mute" style="${type(400, 12.5, 18)};${MUTE}">Oryxa</td>
</tr></table>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;

const PAPERS = ["#80defe", "#feb7d8", "#f0e084", "#84e5ca", "#c9bcff", "#ffc3ae"];

/** The code, each digit on a stamp of its own. Read or copied, it is still one word. */
export function codeHtml(code: string, title: string, pictures: boolean): string {
  // Its dots have the page's colour, so they look like holes in the paper.
  const stamp = (digit: string, n: number) =>
    `<span class="digit" style="display:inline-block;box-sizing:content-box;width:52px;height:63px;margin-right:6px;border:5px dotted ${PAGE};background-color:${PAPERS[n % PAPERS.length]};${FONT};font-weight:700;font-size:31px;line-height:63px;text-align:center;color:#1d1d1f">${safe(digit)}</span>`;
  return page(
    title,
    `<p class="mute" style="${type(400, 15, 23)};${MUTE}">Your sign-in code is</p>
<p style="margin:14px 0 0;font-size:0;line-height:0;white-space:nowrap">${[...code].map(stamp).join("")}</p>
<p class="ink" style="${type(400, 15, 23)};margin-top:22px;${INK}">Enter it where you asked for it. It works for 10 minutes. We will never ask you for it.</p>
<p class="mute" style="${type(400, 15, 23)};margin-top:12px;${MUTE}">If you did not ask for it, ignore this email: nobody gets in without the code.</p>`,
    pictures,
  );
}

type Invitation = {
  to: string;
  organization: string;
  /** Empty when nobody's name is known. */
  inviter: string;
  link: string;
  /** How long it works, as a sentence. */
  works: string;
};

/** The invitation, as a card that came by post. */
export function invitationHtml(invited: Invitation, title: string, pictures: boolean): string {
  const [to, organization, inviter] = [invited.to, invited.organization, invited.inviter].map(safe);
  const signed = `<table ${TABLE} style="margin-top:20px"><tr>
<td width="36" height="36" align="center" valign="middle" style="width:36px;height:36px;border-radius:18px;background-color:#f49a85;background-image:linear-gradient(145deg,#ffb7a5,#f0806b);${type(700, 15, 36)};color:#1d1d1f">${safe([...invited.inviter][0]?.toUpperCase() ?? "")}</td>
<td class="ink" style="padding-left:11px;${type(600, 14, 19)};${INK};${BREAKS}">${inviter}</td>
</tr></table>`;
  const line = (text: string | undefined, above: number) =>
    `<div class="line ink" style="padding:${above}px 0 3px;border-bottom:1px solid #e6e6e6;${type(500, 13, 18)};${INK};${BREAKS}">${text}</div>`;
  // From right to left, so that on a phone, one part under the other, the stamp comes first.
  return page(
    title,
    `<table ${TABLE} width="100%" class="card" bgcolor="#ffffff" style="border-collapse:separate;border:1.5px solid #ebebeb;border-radius:22px;background-color:#ffffff;box-shadow:0 10px 34px rgba(0,0,0,.12);padding:28px 28px 26px 32px">
<tr><td>
<table ${TABLE} width="100%" dir="rtl"><tr>
<td class="part line" dir="ltr" width="158" height="210" valign="top" style="width:158px;height:210px;padding-left:24px;border-left:1px solid #e6e6e6">
<table ${TABLE} width="100%" height="100%" class="side" style="height:100%">
<tr class="sent"><td align="right" valign="top">${pictures ? '<img src="cid:stamp" width="114" height="76" alt="" style="display:block;border:0;margin:-1px -2px 0 0">' : ""}</td></tr>
<tr><td class="to" valign="bottom">${line(to, 0)}${line(organization, 7)}</td></tr>
</table>
</td>
<td class="part words" dir="ltr" valign="top" style="padding-right:26px">
<h1 class="title ink" style="${type(700, 31, 37)};letter-spacing:-.04em;text-wrap:balance;${INK};${BREAKS}">${inviter ? `${inviter} invites you` : "You are invited"} to ${organization}</h1>
<p class="soft" style="${type(400, 15, 23)};margin-top:11px;text-wrap:pretty;${SOFT}">You get an agent of your own, linked to ours. It works for you alone, and asks before it changes anything.</p>
${inviter ? signed : ""}
</td>
</tr></table>
</td></tr>
</table>
<table ${TABLE} style="margin-top:24px"><tr>
<td class="row" style="padding-right:18px"><table ${TABLE}><tr><td class="button" bgcolor="#1d1d1f" style="border-radius:24px;background-color:#1d1d1f"><a href="${safe(invited.link)}" style="display:block;padding:14px 22px;${type(600, 15, 20)};color:#ffffff;text-decoration:none">Open the invitation</a></td></tr></table></td>
<td class="row last mute" style="${type(400, 13.5, 19)};${MUTE}">${safe(invited.works)}</td>
</tr></table>
<p class="mute" style="${type(400, 13.5, 23)};margin-top:20px;${MUTE}">If you were not expecting this invitation, you can safely ignore this email.</p>`,
    pictures,
  );
}
