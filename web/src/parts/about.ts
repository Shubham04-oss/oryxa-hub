// Which of our drawings goes with something, by the words it is called: a file, a reminder, a routine or a chat.
import type { DrawingName } from "./drawing.tsx";

/** The first that fits counts. */
const about: readonly [DrawingName, RegExp][] = [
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
export const drawingFor = (words: string, other: DrawingName): DrawingName =>
  about.find(([, fits]) => fits.test(words))?.[0] ?? other;

/** A file's: what kind it is comes first, and what it is about only for a text. */
export function drawingOf(name: string, type = ""): DrawingName {
  if (type.startsWith("image/") || /\.(jpe?g|png|gif|webp|heic|svg)$/i.test(name)) return "photo";
  if (/\.(xlsx?|csv|tsv|numbers|ods)$/i.test(name)) return "table";
  if (/\.(zip|gz|tar|rar|7z)$/i.test(name)) return "apps";
  return drawingFor(name, "page");
}

/** Where the list of chats is drawn otherwise: what is looked for has a globe there, and a way to go a ticket. */
const chats: readonly ["ticket" | DrawingName, RegExp][] = [
  ["ticket", /\b(flights?|trains?|tickets?|bus|fly)\b/i],
  ["globe", /\b(hotels?|compare|find|search|look up|gift|buy|prices?|book|trip)\b/i],
  ["page", /\bnotes?\b/i],
];
/** A chat's, as the hub does not say what it is about. */
export const drawingOfChat = (title: string): "ticket" | DrawingName =>
  chats.find(([, fits]) => fits.test(title))?.[0] ?? drawingFor(title, "chat");
