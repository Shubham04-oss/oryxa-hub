// Draws what goes along with a mail and writes agent/lib/email-pictures.ts. By hand, when a stamp or a face has
// changed; no part of the build. It needs Playwright (README.md) and, as web/mascot/render.py does, Pillow:
//   node web/visual/mail-pictures.ts
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { served } from "./shoot.ts";

// 256 colours make each a fifth as large, and nobody sees it. The soft ones, a shadow and the edge of the paper, have a
// few of their own: one palette for all would lose the shadow, and white paper its edge on a white card.
const PALETTE = `import io, sys
from PIL import Image
im = Image.open(sys.stdin.buffer).convert("RGBA")
rgb, alpha = im.convert("RGB"), im.getchannel("A")
few = rgb.quantize(112, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB")
few.paste(rgb.point(lambda c: round(c / 51) * 51), mask=alpha.point(lambda a: 255 * (a < 255)))
few.putalpha(alpha.point(lambda a: a if a == 255 else a // 16 * 17))
colours = [colour for _, colour in few.getcolors(1024)]
assert len(colours) <= 256, len(colours)
out = Image.new("P", im.size)
out.putdata([colours.index(pixel) for pixel in few.get_flattened_data()])
out.putpalette(b"".join(bytes(colour) for colour in colours), "RGBA")
png = io.BytesIO()
out.save(png, "PNG", optimize=True)
sys.stdout.buffer.write(png.getvalue())`;

const drawn = await served(async (browser, origin) => {
  // Twice its size, for a sharp screen.
  const page = await (await browser.newContext({ deviceScaleFactor: 2 })).newPage();
  await page.goto(`${origin}/visual/parts.html?board=MailPictures`);
  await page.addStyleTag({ content: "html, body, #root { background: none !important }" });
  // White paper, which looks right on a dark card too.
  await page.evaluate(() => {
    document.documentElement.dataset.look = "light";
  });
  await page.waitForFunction(() => [...document.images].every((one) => one.complete), undefined);
  const all: [string, string][] = [];
  for (const one of await page.locator("[data-picture]").all()) {
    const png = await one.screenshot({ omitBackground: true });
    const small = execFileSync("python3", ["-c", PALETTE], { input: png });
    all.push([(await one.getAttribute("data-picture")) ?? "", small.toString("base64")]);
  }
  return all;
});

writeFileSync(
  join(import.meta.dirname, "../../agent/lib/email-pictures.ts"),
  `// What goes along with a mail, as PNGs at twice their size: a mail app shows no SVG, and the hub's links to none.
// Drawn by web/visual/mail-pictures.ts from the app's own stamps; nobody writes here by hand.
import type { PictureName } from "#lib/email-html.ts";

export const PICTURES: Record<PictureName, string> = {
${drawn.map(([name, png]) => `  ${/\W/.test(name) ? JSON.stringify(name) : name}:\n    "${png}",`).join("\n")}
};
`,
);
console.log(
  `${drawn.length} pictures, ${Math.round(drawn.reduce((sum, [, png]) => sum + png.length, 0) / 1024)} KB`,
);
