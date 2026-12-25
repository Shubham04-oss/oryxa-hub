// Builds build/icon.icns, and the menu bar's trayTemplate.png and @2x, from the design's comet
// (web/public/comet.svg): `pnpm icon`, on a Mac.
// The comet sits on a graphite tile in the Mac's icon shape (824px of 1024, a superellipse): grey
// and black, never blue (the owner's call). Electron draws it; sips and iconutil make the .icns.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const here = import.meta.dirname;
const drawing = readFileSync(join(here, "../../web/public/comet.svg"), "utf8");
const comet = Buffer.from(drawing).toString("base64");
// macOS colours the menu bar's picture itself and reads only what is see-through: the comet's outline
// alone, drawn thicker so it holds at 16px.
const outline = Buffer.from(
  drawing.replace(/<path fill="(#\w+)"/g, (path, fill) =>
    fill === "#2e2e36"
      ? '<path fill="#000" stroke="#000" stroke-width="55"'
      : path.replace(fill, "none"),
  ),
).toString("base64");
// |x|^5 + |y|^5 = 1, close to the Mac's continuous-corner tile.
const tile = Array.from({ length: 360 }, (_, i) => {
  const t = (i / 360) * 2 * Math.PI;
  const f = (v) => Math.sign(v) * Math.abs(v) ** (2 / 5);
  return `${(512 + 412 * f(Math.cos(t))).toFixed(1)},${(512 + 412 * f(Math.sin(t))).toFixed(1)}`;
}).join(" ");
const html = `<body style="margin:0;background:transparent"><svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg">
<defs><clipPath id="tile"><polygon points="${tile}"/></clipPath>
<radialGradient id="light" cx="30%" cy="24%" r="75%"><stop offset="0" stop-color="#3a3a3a"/><stop offset="1" stop-color="#3a3a3a" stop-opacity="0"/></radialGradient></defs>
<g clip-path="url(#tile)"><rect width="1024" height="1024" fill="#0a0a0a"/><rect width="1024" height="1024" fill="url(#light)"/>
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
  for (const [size, file] of [
    [16, "trayTemplate.png"],
    [32, "trayTemplate@2x.png"],
  ]) {
    const drawn = await win.webContents.executeJavaScript(`(async () => {
      const comet = new Image();
      comet.src = "data:image/svg+xml;base64,${outline}";
      await comet.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: ${size}, height: ${size} });
      const at = canvas.getContext("2d");
      at.imageSmoothingQuality = "high";
      at.drawImage(comet, 0, 0, ${size}, ${size});
      return canvas.toDataURL("image/png").split(",")[1];
    })()`);
    writeFileSync(join(here, file), Buffer.from(drawn, "base64"));
  }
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
