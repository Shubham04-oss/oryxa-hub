// What something is about picks its drawing, by its words: a call has a telephone, an invoice a bill.
import type { DrawingName } from "./drawing.tsx";

/** The first that fits wins. */
const ABOUT: readonly (readonly [DrawingName, RegExp])[] = [
  ["sun", /\b(brief|good morning)/i],
  ["phone", /\b(call|phone|ring)/i],
  ["plant", /\b(plant|water|garden|flower)/i],
  ["bed", /\b(hotel|flight|trip|travel|train|room)/i],
  ["tag", /\b(price|offer|discount)/i],
  ["receipt", /\breceipt/i],
  ["bill", /\b(invoice|bill|pay|due|cost|rent)/i],
  ["pencil", /\b(note|question|draft|write)/i],
  ["photo", /(whiteboard|photo|picture|\.jpg|\.png)/i],
  ["table", /(\.xlsx|\.csv|\blist\b|compare)/i],
  ["apps", /\.zip/i],
  ["mail", /\b(mail|send|reply|letter|post)/i],
  ["calendar", /\b(meeting|review|calendar|book|day|week)/i],
  ["page", /(\bfile|report|\.pdf)/i],
];

/** `other` where nothing in the words says it. */
export const about = (words: string, other: DrawingName): DrawingName =>
  ABOUT.find(([, fits]) => fits.test(words))?.[0] ?? other;
