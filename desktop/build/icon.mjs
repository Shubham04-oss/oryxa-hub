// Draws build/icon.icns and the menu bar's five pictures (build/tray) from the design's three drawings of the logo:
// whole (build/logo.svg), tiny (web/public/logo-tiny.svg) and in one colour (build/menu-bar.svg). `pnpm icon`, on
// any system. Electron draws them, and this packs them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const here = import.meta.dirname;
/** What is in a drawing, without its frame. Each is on a grid of 200. */
const inside = (file) =>
  readFileSync(join(here, file), "utf8").replace(/^<svg[^>]*>|<\/svg>\s*$/g, "");

// ---- The app's icon: the logo in the Mac's icon shape (824px of 1024).

// |x|^5 + |y|^5 = 1, close to the Mac's continuous-corner tile.
const tile = Array.from({ length: 360 }, (_, i) => {
  const t = (i / 360) * 2 * Math.PI;
  const f = (v) => Math.sign(v) * Math.abs(v) ** (2 / 5);
  return `${(512 + 412 * f(Math.cos(t))).toFixed(1)},${(512 + 412 * f(Math.sin(t))).toFixed(1)}`;
}).join(" ");
// Its paper is white, so a hairline keeps its edge on a white window.
const iconOf = (logo) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
<clipPath id="shape"><polygon points="${tile}"/></clipPath>
<g clip-path="url(#shape)"><g transform="translate(100 100) scale(4.12)">${logo}</g>
<polygon points="${tile}" fill="none" stroke="#000" stroke-opacity=".14" stroke-width="8"/></g></svg>`;
const whole = iconOf(inside("logo.svg"));
// The Comet's fine lines blur at 32 points and under, so there it is in one line. Its own corners are wider.
const tiny = iconOf(inside("../../web/public/logo-tiny.svg").replace(/rx="45"/, ""));

// ---- The menu bar's: 22 points square, the stamp 17 of them, with the Comet cut out. macOS reads only what is
// see-through and colours the rest itself, for a light and a dark menu bar.

const [TRAY, Y, SIZE] = [22, 3.3, 17];
const stamp = inside("menu-bar.svg");
/** The Comet's line alone, and the stamp's edge. */
const [, line] = /<mask[^>]*><rect[^>]*><\/rect>(.*)<\/mask>/s.exec(stamp);
const [, edge] = / d="(M0 0H[^"]*)"/.exec(stamp);
/** `more` stands at the stamp's upper corner, with a gap of `clear` around its middle: in one colour it would be lost. */
const trayOf = ({
  drawing = stamp,
  faint = 1,
  clear = 0,
  more = "",
}) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TRAY} ${TRAY}">
<mask id="gap"><rect width="${TRAY}" height="${TRAY}" fill="#fff"/><circle cx="17.2" cy="4.4" r="${clear}" fill="#000"/></mask>
<g mask="url(#gap)"><g transform="translate(0 ${Y}) scale(${SIZE / 200})" opacity="${faint}">${drawing}</g></g>${more}</svg>`;
/** The arc there, turned by so many degrees. */
const arc = (turned) =>
  `<circle cx="17.2" cy="4.4" r="3.1" fill="none" stroke="#000" stroke-width="1.9" stroke-linecap="round" stroke-dasharray="12.5 30" transform="rotate(${turned} 17.2 4.4)"/>`;
// As TURNS in src/tray.ts.
const TURNS = 12;
const tray = {
  Ready: trayOf({}),
  Waiting: trayOf({ clear: 5.6, more: '<circle cx="17.2" cy="4.4" r="3.9"/>' }),
  Connecting: trayOf({ faint: 0.4 }),
  SignedOut: trayOf({
    // Its edge is drawn inwards, so it is as large as the others.
    drawing: `<clipPath id="in"><path d="${edge}"/></clipPath>
<path clip-path="url(#in)" d="${edge}" transform="translate(6 6)" fill="none" stroke="#000" stroke-width="20"/><g transform="translate(100 100) scale(.84) translate(-100 -100)">${line}</g>`,
  }),
  ...Object.fromEntries(
    Array.from({ length: TURNS }, (_, n) => [
      `Working${n}`,
      trayOf({ clear: 5.9, more: arc((360 / TURNS) * n) }),
    ]),
  ),
};

/** An .icns: each size as a PNG, under the name macOS has for it. */
function icns(pictures) {
  const parts = pictures.map(([name, png]) => {
    const head = Buffer.alloc(8);
    head.write(name, "latin1");
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const all = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.write("icns", "latin1");
  head.writeUInt32BE(all.length + 8, 4);
  return Buffer.concat([head, all]);
}
/** Each with the pixels of the size it is for: 16 at two to the point, 32 at two, 128, and so on. */
const sizes = [
  ...[
    ["ic11", 32],
    ["ic12", 64],
    ["ic07", 128],
    ["ic13", 256],
  ],
  ...[
    ["ic08", 256],
    ["ic14", 512],
    ["ic09", 512],
    ["ic10", 1024],
  ],
];

app.disableHardwareAcceleration();
// .then, not a top-level await: an ES module main that awaits ready never gets it.
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("data:text/html,<title>icon</title>");
  const draw = async (svg, size) => {
    const drawn = await win.webContents.executeJavaScript(`(async () => {
      const picture = new Image();
      picture.src = "data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}";
      await picture.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: ${size}, height: ${size} });
      const at = canvas.getContext("2d");
      at.imageSmoothingQuality = "high";
      at.drawImage(picture, 0, 0, ${size}, ${size});
      return canvas.toDataURL("image/png").split(",")[1];
    })()`);
    return Buffer.from(drawn, "base64");
  };
  rmSync(join(here, "tray"), { recursive: true, force: true });
  mkdirSync(join(here, "tray"));
  for (const [name, svg] of Object.entries(tray))
    for (const [scale, suffix] of [
      [1, ""],
      [2, "@2x"],
    ])
      writeFileSync(
        join(here, "tray", `tray${name}Template${suffix}.png`),
        await draw(svg, TRAY * scale),
      );
  const pictures = [];
  for (const [name, size] of sizes)
    pictures.push([name, await draw(size > 64 ? whole : tiny, size)]);
  writeFileSync(join(here, "icon.icns"), icns(pictures));
  console.log("wrote build/icon.icns and build/tray");
  app.quit();
});
