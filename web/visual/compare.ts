// How far a picture of ours is from the drawn one, and where.
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

/** What counts as another colour, from 0 to 1. Two greys of the dark look are only 0.03 apart. */
const THRESHOLD = 0.02;
/** Differences closer than this many pixels are one place. */
const CELL = 8;

type Place = { x: number; y: number; width: number; height: number };
/** That part of a picture. */
export function cut(picture: Buffer, { x, y, width, height }: Place): Buffer {
  const whole = PNG.sync.read(picture);
  if (!x && !y && whole.width === width && whole.height === height) return picture;
  const part = new PNG({ width, height });
  PNG.bitblt(whole, part, x, y, width, height, 0, 0);
  return PNG.sync.write(part);
}

export type Box = Place & { pixels: number };
export type Compared = {
  /** Of all pixels, those that differ, in percent. Smoothed edges of letters and shapes do not count. */
  percent: number;
  /** Where, the largest first. */
  boxes: Box[];
  /** Ours, the drawn one and the difference side by side. */
  sheet: Buffer;
};

export function compare(ours: Buffer, drawn: Buffer): Compared {
  const [a, b] = [PNG.sync.read(ours), PNG.sync.read(drawn)];
  const { width, height } = a;
  if (b.width !== width || b.height !== height)
    throw new Error(`ours is ${width}x${height}, the drawn one ${b.width}x${b.height}`);
  const [shown, mask] = [new PNG({ width, height }), new PNG({ width, height })];
  const options = { threshold: THRESHOLD, alpha: 0.25 };
  pixelmatch(a.data, b.data, shown.data, width, height, options);
  const differ = pixelmatch(a.data, b.data, mask.data, width, height, {
    ...options,
    diffMask: true,
  });
  return {
    percent: (differ / (width * height)) * 100,
    boxes: boxesOf(mask),
    sheet: PNG.sync.write(beside([a, b, shown])),
  };
}

/** The places of a mask's red pixels, joined where they are near each other. */
export function boxesOf({ width, height, data }: PNG): Box[] {
  const across = Math.ceil(width / CELL);
  const down = Math.ceil(height / CELL);
  const count = new Uint32Array(across * down);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      // Transparent where nothing differs, and red where something does.
      if (data[(y * width + x) * 4 + 3])
        count[Math.floor(y / CELL) * across + Math.floor(x / CELL)]++;
  const seen = new Uint8Array(count.length);
  const boxes: Box[] = [];
  for (let start = 0; start < count.length; start++) {
    if (!count[start] || seen[start]) continue;
    let [left, top, right, bottom, pixels] = [across, down, 0, 0, 0];
    const next = [start];
    seen[start] = 1;
    for (let cell = next.pop(); cell !== undefined; cell = next.pop()) {
      const [x, y] = [cell % across, Math.floor(cell / across)];
      pixels += count[cell];
      [left, top] = [Math.min(left, x), Math.min(top, y)];
      [right, bottom] = [Math.max(right, x), Math.max(bottom, y)];
      for (let j = Math.max(0, y - 1); j <= Math.min(down - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(across - 1, x + 1); i++) {
          const near = j * across + i;
          if (!count[near] || seen[near]) continue;
          seen[near] = 1;
          next.push(near);
        }
    }
    boxes.push({
      x: left * CELL,
      y: top * CELL,
      width: Math.min(width, (right + 1) * CELL) - left * CELL,
      height: Math.min(height, (bottom + 1) * CELL) - top * CELL,
      pixels,
    });
  }
  return boxes.sort((one, two) => two.pixels - one.pixels);
}

const GAP = 16;
function beside(pictures: readonly PNG[]): PNG {
  const [{ width, height }] = pictures;
  const sheet = new PNG({ width: pictures.length * (width + GAP) - GAP, height });
  sheet.data.fill(255);
  for (const [i, picture] of pictures.entries())
    PNG.bitblt(picture, sheet, 0, 0, width, height, i * (width + GAP), 0);
  return sheet;
}
