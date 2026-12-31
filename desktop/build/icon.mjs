// Draws build/icon.icns and the menu bar's five pictures (build/tray), from the design's comet
// (web/public/comet.svg): `pnpm icon`, on any system. Electron draws them, and this packs them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const here = import.meta.dirname;
// All its lines as one shape, as the design draws it in one colour: what lies in another line is a gap.
const comet = [
  ...readFileSync(join(here, "../../web/public/comet.svg"), "utf8").matchAll(/ d="([^"]+)"/g),
]
  .map(([, d]) => d)
  .join("");
/** The comet in a box of its own, with `air` around it, in hundredths of its size. */
const cometAt = ({ x, y, size, air = 0, style }) => {
  const step = 1664 / 100;
  const box = [380 - air * step, 396 - air * step, 1664 + 2 * air * step, 1664 + 2 * air * step];
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="${box.join(" ")}"><path fill-rule="evenodd" d="${comet}" ${style}/></svg>`;
};

// ---- The app's icon: the comet in silver on a graphite tile in the Mac's icon shape (824px of 1024).

// |x|^5 + |y|^5 = 1, close to the Mac's continuous-corner tile.
const tile = Array.from({ length: 360 }, (_, i) => {
  const t = (i / 360) * 2 * Math.PI;
  const f = (v) => Math.sign(v) * Math.abs(v) ** (2 / 5);
  return `${(512 + 412 * f(Math.cos(t))).toFixed(1)},${(512 + 412 * f(Math.sin(t))).toFixed(1)}`;
}).join(" ");
// As in the design's notifications, 145 degrees across the tile; the comet has 25 of its 40 points.
const [dx, dy] = [Math.sin((145 * Math.PI) / 180), -Math.cos((145 * Math.PI) / 180)];
const half = (824 * (Math.abs(dx) + Math.abs(dy))) / 2;
const ends = `x1="${512 - dx * half}" y1="${512 - dy * half}" x2="${512 + dx * half}" y2="${512 + dy * half}"`;
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
<defs><linearGradient id="graphite" gradientUnits="userSpaceOnUse" ${ends}><stop offset="0" stop-color="#34353e"/><stop offset=".6" stop-color="#0b0b0e"/></linearGradient></defs>
<polygon points="${tile}" fill="url(#graphite)"/>
${cometAt({ x: 254.5, y: 254.5, size: 515, style: 'fill="#f3f3f8"' })}</svg>`;

// ---- The menu bar's: 22 points square, the comet 17 of them, as drawn. macOS reads only what is
// see-through and colours the rest itself, for a light and a dark menu bar.

const [TRAY, X, Y, SIZE] = [22, 0, 3, 17];
const ink = 'fill="#000"';
const trayOf = (style, more = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TRAY} ${TRAY}">${cometAt({ x: X, y: Y, size: SIZE, air: 3, style })}${more}</svg>`;
/** The arc beside the comet, turned by so many degrees. */
const arc = (turned) => {
  const at = `${X + 17.1} ${Y + 7.8}`;
  const [cx, cy] = at.split(" ");
  return `<circle cx="${cx}" cy="${cy}" r="3.7" fill="none" stroke="#000" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="8 30" transform="rotate(${turned} ${at})"/>`;
};
/** A dot over the end of the tail, with a gap around it: in one colour it would be lost in the comet. */
const dotted = () => {
  const r = (0.42 * SIZE) / 2;
  const at = `cx="${X + SIZE + 0.16 * SIZE - r}" cy="${Y - 0.06 * SIZE + r}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TRAY} ${TRAY}">
<defs><mask id="gap"><rect width="${TRAY}" height="${TRAY}" fill="#fff"/><circle ${at} r="${r + 1.5}" fill="#000"/></mask></defs>
<g mask="url(#gap)">${cometAt({ x: X, y: Y, size: SIZE, air: 3, style: ink })}</g><circle ${at} r="${r}"/></svg>`;
};
// As TURNS in src/tray.ts.
const TURNS = 12;
const tray = {
  Ready: trayOf(ink),
  Waiting: dotted(),
  Connecting: trayOf('fill="#000" fill-opacity=".4"'),
  SignedOut: trayOf(
    `fill="none" stroke="#000" stroke-width="${2 * 16.64}" stroke-linejoin="round"`,
  ),
  ...Object.fromEntries(
    Array.from({ length: TURNS }, (_, n) => [`Working${n}`, trayOf(ink, arc((360 / TURNS) * n))]),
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
  for (const [name, size] of sizes) pictures.push([name, await draw(icon, size)]);
  writeFileSync(join(here, "icon.icns"), icns(pictures));
  console.log("wrote build/icon.icns and build/tray");
  app.quit();
});
