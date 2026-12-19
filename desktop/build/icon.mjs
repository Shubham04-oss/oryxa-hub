// Builds build/icon.icns from the design's comet (web/public/comet.svg): `pnpm icon`, on a Mac.
// The comet sits on a dark tile in the Mac's icon shape (824px of 1024, a superellipse), coloured
// like the design's window backdrop. Electron draws it; sips and iconutil make the .icns.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const here = import.meta.dirname;
const comet = readFileSync(join(here, "../../web/public/comet.svg")).toString("base64");
// |x|^5 + |y|^5 = 1, close to the Mac's continuous-corner tile.
const tile = Array.from({ length: 360 }, (_, i) => {
  const t = (i / 360) * 2 * Math.PI;
  const f = (v) => Math.sign(v) * Math.abs(v) ** (2 / 5);
  return `${(512 + 412 * f(Math.cos(t))).toFixed(1)},${(512 + 412 * f(Math.sin(t))).toFixed(1)}`;
}).join(" ");
const html = `<body style="margin:0;background:transparent"><svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg">
<defs><clipPath id="tile"><polygon points="${tile}"/></clipPath>
<radialGradient id="violet" cx="30%" cy="28%" r="60%"><stop offset="0" stop-color="#3b2a6b"/><stop offset="1" stop-color="#3b2a6b" stop-opacity="0"/></radialGradient>
<radialGradient id="blue" cx="78%" cy="82%" r="55%"><stop offset="0" stop-color="#1d3466"/><stop offset="1" stop-color="#1d3466" stop-opacity="0"/></radialGradient></defs>
<g clip-path="url(#tile)"><rect width="1024" height="1024" fill="#05050c"/><rect width="1024" height="1024" fill="url(#violet)"/><rect width="1024" height="1024" fill="url(#blue)"/>
<image href="data:image/svg+xml;base64,${comet}" x="222" y="222" width="580" height="580"/></g>
<polygon points="${tile}" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="3"/></svg></body>`;

app.disableHardwareAcceleration();
// .then, not a top-level await: an ES module main that awaits ready never gets it.
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true },
  });
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
  await new Promise((r) => setTimeout(r, 500));
  const png = (await win.webContents.capturePage()).toPNG();
  const set = join(mkdtempSync(join(tmpdir(), "oryxa-icon-")), "icon.iconset");
  execFileSync("mkdir", [set]);
  writeFileSync(join(set, "icon_512x512@2x.png"), png);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [scale, suffix] of [
      [1, ""],
      [2, "@2x"],
    ]) {
      if (size === 512 && scale === 2) continue;
      const out = join(set, `icon_${size}x${size}${suffix}.png`);
      execFileSync(
        "sips",
        [
          "-z",
          String(size * scale),
          String(size * scale),
          join(set, "icon_512x512@2x.png"),
          "--out",
          out,
        ],
        { stdio: "ignore" },
      );
    }
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", join(here, "icon.icns")]);
  console.log("wrote build/icon.icns");
  app.quit();
});
