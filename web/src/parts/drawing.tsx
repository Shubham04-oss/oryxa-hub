// Our own 35 drawings: one pen, one grid of 32, and one soft spot of colour printed a little beside the
// line, as on an old stamp. The same drawing is small beside a word and large on a card.

/** Its line, and the shape of its spot. A plus and a hash have none. */
const drawings = {
  chat: {
    tone: "sky",
    pen: "M7.5 6H24.5A3 3 0 0 1 27.5 9V18A3 3 0 0 1 24.5 21H15.5L9.5 26.5V21H7.5A3 3 0 0 1 4.5 18V9A3 3 0 0 1 7.5 6ZM10 11.5H22M10 15.5H17",
    spot: "M7.5 6H24.5A3 3 0 0 1 27.5 9V18A3 3 0 0 1 24.5 21H15.5L9.5 26.5V21H7.5A3 3 0 0 1 4.5 18V9A3 3 0 0 1 7.5 6Z",
  },
  globe: {
    tone: "mint",
    pen: "M23.5 13.5A8.5 8.5 0 1 1 6.5 13.5A8.5 8.5 0 1 1 23.5 13.5ZM6.5 13.5H23.5M15 5C18 7.7 18.8 10.5 18.8 13.5S18 19.3 15 22C12 19.3 11.2 16.5 11.2 13.5S12 7.7 15 5M23.5 4.5A12.5 12.5 0 0 1 8.5 24.2M15.5 26V28.5M11 28.5H20",
    spot: "M23.5 13.5A8.5 8.5 0 1 1 6.5 13.5A8.5 8.5 0 1 1 23.5 13.5Z",
  },
  screen: {
    tone: "lilac",
    pen: "M7 5.5H25A2.5 2.5 0 0 1 27.5 8V19A2.5 2.5 0 0 1 25 21.5H7A2.5 2.5 0 0 1 4.5 19V8A2.5 2.5 0 0 1 7 5.5ZM13 21.5L12 27M19 21.5L20 27M9.5 27H22.5M13.5 9.8L19.7 12.3L17 13.5L15.8 16.2Z",
    spot: "M7 5.5H25A2.5 2.5 0 0 1 27.5 8V19A2.5 2.5 0 0 1 25 21.5H7A2.5 2.5 0 0 1 4.5 19V8A2.5 2.5 0 0 1 7 5.5Z",
  },
  page: {
    tone: "sun",
    pen: "M9 4.5H18.5L25 11V25.5A2 2 0 0 1 23 27.5H9A2 2 0 0 1 7 25.5V6.5A2 2 0 0 1 9 4.5ZM18.5 4.5V9A2 2 0 0 0 20.5 11H25M11.5 16.5H20.5M11.5 21H17",
    spot: "M9 4.5H18.5L25 11V25.5A2 2 0 0 1 23 27.5H9A2 2 0 0 1 7 25.5V6.5A2 2 0 0 1 9 4.5Z",
  },
  clock: {
    tone: "coral",
    pen: "M25 17.5A9 9 0 1 1 7 17.5A9 9 0 1 1 25 17.5ZM16 12.5V17.5L19.3 19.8M5.5 11A4.2 4.2 0 0 1 11.2 6.3M26.5 11A4.2 4.2 0 0 0 20.8 6.3M10 24.7L8 27.5M22 24.7L24 27.5",
    spot: "M25 17.5A9 9 0 1 1 7 17.5A9 9 0 1 1 25 17.5Z",
  },
  home: {
    tone: "coral",
    pen: "M4.5 15L16 5.5L27.5 15M7.5 13V26H24.5V13M13 26V20.5A3 3 0 0 1 19 20.5V26M21.5 9.5V5.5H24V11.5",
    spot: "M7.5 13L16 6L24.5 13V26H7.5Z",
  },
  inbox: {
    tone: "coral",
    pen: "M10 9H22A5.5 5.5 0 0 1 27.5 14.5V22H15.5V14.5A5.5 5.5 0 0 0 10 9ZM10 9A5.5 5.5 0 0 0 4.5 14.5V22H15.5M16 22V28.5M20.5 15V7H25V10.5H20.5M7.8 15.5H12.2",
    spot: "M10 9A5.5 5.5 0 0 1 15.5 14.5V22H4.5V14.5A5.5 5.5 0 0 1 10 9Z",
  },
  search: {
    tone: "sky",
    pen: "M22.5 14A8.5 8.5 0 1 1 5.5 14A8.5 8.5 0 1 1 22.5 14ZM20.5 20.5L27 27M9.5 13.5A4.5 4.5 0 0 1 13.5 9.5",
    spot: "M22.5 14A8.5 8.5 0 1 1 5.5 14A8.5 8.5 0 1 1 22.5 14Z",
  },
  loop: {
    tone: "lilac",
    pen: "M24.3 19.5A9 9 0 1 1 24 11.6M24.8 6.5L24.3 12L18.9 11.2M12.5 16.3L15 18.8L19.5 13.8",
    spot: "M25 16A9 9 0 1 1 7 16A9 9 0 1 1 25 16Z",
  },
  bell: {
    tone: "sun",
    pen: "M7.5 22.5C9.6 20.6 10 18.2 10 15A6 6 0 0 1 22 15C22 18.2 22.4 20.6 24.5 22.5ZM16 9V6.5M13.3 26A2.9 2.9 0 0 0 18.7 26M5.5 11.5C5.8 9.3 6.7 7.5 8.2 6M26.5 11.5C26.2 9.3 25.3 7.5 23.8 6",
    spot: "M7.5 22.5C9.6 20.6 10 18.2 10 15A6 6 0 0 1 22 15C22 18.2 22.4 20.6 24.5 22.5Z",
  },
  sun: {
    tone: "sun",
    pen: "M3.5 23H28.5M8.5 23A7.5 7.5 0 0 1 23.5 23M16 7V10.5M6 11.8L8.5 14.3M26 11.8L23.5 14.3M9 27H23",
    spot: "M8.5 23A7.5 7.5 0 0 1 23.5 23Z",
  },
  phone: {
    tone: "mint",
    pen: "M10 5L13.5 10.5L10.9 13.4C12 16.6 15.2 20 18.7 21.3L21.5 18.6L27 22C27 25 24.8 27.2 21.9 26.9C13 26 5.5 18.5 5 9.9C4.9 7.1 7.1 4.9 10 5ZM18.5 5.5C22.7 6 26 9.3 26.5 13.5M18.5 10.3C20.2 10.7 21.4 11.9 21.7 13.6",
    spot: "M10 5L13.5 10.5L10.9 13.4C12 16.6 15.2 20 18.7 21.3L21.5 18.6L27 22C27 25 24.8 27.2 21.9 26.9C13 26 5.5 18.5 5 9.9C4.9 7.1 7.1 4.9 10 5Z",
  },
  plant: {
    tone: "mint",
    pen: "M10 20.5H22L20.5 28H11.5ZM8.5 20.5H23.5M16 20.5V13M16 13.5C11 13.5 8 10.5 8 5.5C13 5.5 16 8.5 16 13.5ZM16 16.5C16 12.3 18.7 9.8 23.5 9.8C23.5 14.2 20.8 16.5 16 16.5Z",
    spot: "M16 13.5C11 13.5 8 10.5 8 5.5C13 5.5 16 8.5 16 13.5ZM16 16.5C16 12.3 18.7 9.8 23.5 9.8C23.5 14.2 20.8 16.5 16 16.5Z",
  },
  tag: {
    tone: "pink",
    pen: "M16.5 4.8H25A2.2 2.2 0 0 1 27.2 7V15.5L16.8 25.9A2 2 0 0 1 14 25.9L6.1 18A2 2 0 0 1 6.1 15.2ZM23.8 10A1.8 1.8 0 1 1 20.2 10A1.8 1.8 0 1 1 23.8 10ZM11.5 16.5L15.5 20.5M14.5 13.5L18.5 17.5",
    spot: "M16.5 4.8H25A2.2 2.2 0 0 1 27.2 7V15.5L16.8 25.9A2 2 0 0 1 14 25.9L6.1 18A2 2 0 0 1 6.1 15.2Z",
  },
  bill: {
    tone: "sun",
    pen: "M16.5 27.5H8A2 2 0 0 1 6 25.5V6.5A2 2 0 0 1 8 4.5H20A2 2 0 0 1 22 6.5V13.5M10 10H18M10 14.5H15M10 19H13.5M27 21.5A5.5 5.5 0 1 1 16 21.5A5.5 5.5 0 1 1 27 21.5ZM23.3 21.5A1.8 1.8 0 1 1 19.7 21.5A1.8 1.8 0 1 1 23.3 21.5Z",
    spot: "M27 21.5A5.5 5.5 0 1 1 16 21.5A5.5 5.5 0 1 1 27 21.5Z",
  },
  receipt: {
    tone: "pink",
    pen: "M8.5 4.5H23.5V27.5L21 25.5L18.5 27.5L16 25.5L13.5 27.5L11 25.5L8.5 27.5ZM12.5 10H19.5M12.5 14.5H19.5M12.5 19.5H16",
    spot: "M8.5 4.5H23.5V27.5L21 25.5L18.5 27.5L16 25.5L13.5 27.5L11 25.5L8.5 27.5Z",
  },
  bed: {
    tone: "sky",
    pen: "M4.5 26V7.5M4.5 22H27.5V26M27.5 22V17.5A3.5 3.5 0 0 0 24 14H13.5V22M11.3 16A2.3 2.3 0 1 1 6.7 16A2.3 2.3 0 1 1 11.3 16Z",
    spot: "M13.5 14H24A3.5 3.5 0 0 1 27.5 17.5V22H13.5Z",
  },
  mail: {
    tone: "pink",
    pen: "M6 7.5H26A2 2 0 0 1 28 9.5V22.5A2 2 0 0 1 26 24.5H6A2 2 0 0 1 4 22.5V9.5A2 2 0 0 1 6 7.5ZM4.7 9L14.7 17.2A2 2 0 0 0 17.3 17.2L27.3 9",
    spot: "M6 7.5H26A2 2 0 0 1 28 9.5V22.5A2 2 0 0 1 26 24.5H6A2 2 0 0 1 4 22.5V9.5A2 2 0 0 1 6 7.5Z",
  },
  calendar: {
    tone: "coral",
    pen: "M7.5 7H24.5A2.5 2.5 0 0 1 27 9.5V24A2.5 2.5 0 0 1 24.5 26.5H7.5A2.5 2.5 0 0 1 5 24V9.5A2.5 2.5 0 0 1 7.5 7ZM5 13H27M11 4.5V9.5M21 4.5V9.5M10.5 17.5H11M16 17.5H16.5M10.5 21.8H11M23.1 20.5A2.6 2.6 0 1 1 17.9 20.5A2.6 2.6 0 1 1 23.1 20.5Z",
    spot: "M5 13V9.5A2.5 2.5 0 0 1 7.5 7H24.5A2.5 2.5 0 0 1 27 9.5V13Z",
  },
  spark: {
    tone: "lilac",
    pen: "M16 5C16.9 11.5 20 14.9 26.5 16C20 17.1 16.9 20.5 16 27C15.1 20.5 12 17.1 5.5 16C12 14.9 15.1 11.5 16 5ZM25.5 5V9M23.5 7H27.5",
    spot: "M16 5C16.9 11.5 20 14.9 26.5 16C20 17.1 16.9 20.5 16 27C15.1 20.5 12 17.1 5.5 16C12 14.9 15.1 11.5 16 5Z",
  },
  photo: {
    tone: "mint",
    pen: "M7 6H25A2.5 2.5 0 0 1 27.5 8.5V23.5A2.5 2.5 0 0 1 25 26H7A2.5 2.5 0 0 1 4.5 23.5V8.5A2.5 2.5 0 0 1 7 6ZM13.3 12.5A2.3 2.3 0 1 1 8.7 12.5A2.3 2.3 0 1 1 13.3 12.5ZM4.5 22.5L12 17L16.5 20.5L21.5 14.5L27.5 20",
    spot: "M4.5 22.5L12 17L16.5 20.5L21.5 14.5L27.5 20V23.5A2.5 2.5 0 0 1 25 26H7A2.5 2.5 0 0 1 4.5 23.5Z",
  },
  table: {
    tone: "mint",
    pen: "M7 6H25A2.5 2.5 0 0 1 27.5 8.5V23.5A2.5 2.5 0 0 1 25 26H7A2.5 2.5 0 0 1 4.5 23.5V8.5A2.5 2.5 0 0 1 7 6ZM4.5 12.5H27.5M4.5 19.3H27.5M12.5 6V26",
    spot: "M4.5 12.5V8.5A2.5 2.5 0 0 1 7 6H25A2.5 2.5 0 0 1 27.5 8.5V12.5Z",
  },
  folder: {
    tone: "sky",
    pen: "M4.5 10A2.5 2.5 0 0 1 7 7.5H12.5L15.5 10.5H25A2.5 2.5 0 0 1 27.5 13V22.5A2.5 2.5 0 0 1 25 25H7A2.5 2.5 0 0 1 4.5 22.5ZM4.5 14.5H27.5",
    spot: "M4.5 14.5H27.5V22.5A2.5 2.5 0 0 1 25 25H7A2.5 2.5 0 0 1 4.5 22.5Z",
  },
  apps: {
    tone: "coral",
    pen: "M5 11L16 5.5L27 11V22L16 27.5L5 22ZM5 11L16 16.5L27 11M16 16.5V27.5M10.5 8.3L21.5 13.7V18",
    spot: "M5 11L16 5.5L27 11L16 16.5Z",
  },
  pencil: {
    tone: "sun",
    pen: "M5.5 26.5L7 20.5L20.8 6.7A2.9 2.9 0 0 1 25.3 11.2L11.5 25ZM18.3 9.2L22.8 13.7M16 26.5H26.5",
    spot: "M7 20.5L18.3 9.2L22.8 13.7L11.5 25L5.5 26.5Z",
  },
  hash: { tone: "sky", pen: "M5.5 12H26.5M5.5 20H26.5M13.5 5L10.5 27M21.5 5L18.5 27", spot: "" },
  plus: { tone: "sky", pen: "M16 7.5V24.5M7.5 16H24.5", spot: "" },
  person: {
    tone: "coral",
    pen: "M27 16A11 11 0 1 1 5 16A11 11 0 1 1 27 16ZM12 13.5V15M20 13.5V15M11.5 19.5C13.9 22.3 18.1 22.3 20.5 19.5",
    spot: "M27 16A11 11 0 1 1 5 16A11 11 0 1 1 27 16Z",
  },
  scale: {
    tone: "sky",
    pen: "M5 21.5A11 11 0 0 1 27 21.5ZM5 21.5V26H27V21.5M16 21.5L20.8 14.5M9.3 17L10.5 17.8M12.3 13.5L13.2 14.8M22.7 17L21.7 17.7",
    spot: "M5 21.5A11 11 0 0 1 27 21.5Z",
  },
  memory: {
    tone: "coral",
    pen: "M9 4.5H25V27.5H9A2.5 2.5 0 0 1 6.5 25V7A2.5 2.5 0 0 1 9 4.5ZM11 4.5V27.5M15.5 4.5V13L18.2 10.8L21 13V4.5",
    spot: "M15.5 4.5V13L18.2 10.8L21 13V4.5Z",
  },
  key: {
    tone: "sun",
    pen: "M17 11.5A6 6 0 1 1 5 11.5A6 6 0 1 1 17 11.5ZM15.3 15.8L26 26.5M21.5 22L18.8 24.7M24.5 25L22.3 27.2M9.3 9.8H9.4",
    spot: "M17 11.5A6 6 0 1 1 5 11.5A6 6 0 1 1 17 11.5Z",
  },
  mac: {
    tone: "sky",
    pen: "M8.5 6.5H23.5A2 2 0 0 1 25.5 8.5V18.5A2 2 0 0 1 23.5 20.5H8.5A2 2 0 0 1 6.5 18.5V8.5A2 2 0 0 1 8.5 6.5ZM3.5 25H28.5M6.5 20.5L4 25M25.5 20.5L28 25",
    spot: "M8.5 6.5H23.5A2 2 0 0 1 25.5 8.5V18.5A2 2 0 0 1 23.5 20.5H8.5A2 2 0 0 1 6.5 18.5V8.5A2 2 0 0 1 8.5 6.5Z",
  },
  team: {
    tone: "mint",
    pen: "M18.7 12.5A7.2 7.2 0 1 1 4.3 12.5A7.2 7.2 0 1 1 18.7 12.5ZM18.3 10.2A7.2 7.2 0 1 1 13.7 20M9.2 11V12.2M13.8 11V12.2M9 15.2C10.5 16.7 12.5 16.7 14 15.2M19.5 15.5V16.5M23.5 15.5V16.5M19 19.7C20.3 20.9 22.3 20.9 23.6 19.7",
    spot: "M27.7 17.2A7.2 7.2 0 1 1 13.3 17.2A7.2 7.2 0 1 1 27.7 17.2Z",
  },
  org: {
    tone: "pink",
    pen: "M5 14L16 6.5L27 14M7 14V26.5H25V14M4 26.5H28M13.3 26.5V21A2.7 2.7 0 0 1 18.7 21V26.5M16 6.5V2.5H20.5V5H16M11 17.5H11.2M20.8 17.5H21",
    spot: "M5 14L16 6.5L27 14Z",
  },
  audit: {
    tone: "lilac",
    pen: "M15.5 27.5H8A2 2 0 0 1 6 25.5V6.5A2 2 0 0 1 8 4.5H21A2 2 0 0 1 23 6.5V13M10.5 10H18.5M10.5 14.5H15.5M27 21.5A5.5 5.5 0 1 1 16 21.5A5.5 5.5 0 1 1 27 21.5ZM19 21.6L20.9 23.5L24 20",
    spot: "M27 21.5A5.5 5.5 0 1 1 16 21.5A5.5 5.5 0 1 1 27 21.5Z",
  },
} as const;

export type DrawingName = keyof typeof drawings;
export const DRAWINGS = Object.keys(drawings) as DrawingName[];

/** What a few words are about, by the first of these that is in them. */
const ABOUT: readonly [DrawingName, RegExp][] = [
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
/** The drawing for a reminder, a routine or a file, by its words; `other` where they say nothing. */
export const drawingFor = (words: string, other: DrawingName): DrawingName =>
  ABOUT.find(([, says]) => says.test(words))?.[0] ?? other;

/** How heavy the pen is, on the grid of 32: the smaller the drawing, the heavier. */
const penAt = (size: number) =>
  size <= 21
    ? 2.1
    : size <= 24
      ? 1.9
      : size <= 26
        ? 1.8
        : size <= 30
          ? 1.6
          : size <= 36
            ? 1.5
            : 1.4;

/** Always beside words (visible or for screen readers), never alone. */
export function Drawing(props: {
  name: DrawingName;
  size?: number;
  /** The width of the line where a screen draws it with another. */
  pen?: number;
  /** Only its line, as an icon beside a word or in a round place. */
  plain?: boolean;
}) {
  const { name, size = 21, pen = penAt(size) } = props;
  const { tone, pen: line, spot } = drawings[name];
  return (
    <svg className="drawing" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      {spot && !props.plain && <path className="drawing-spot" data-tone={tone} d={spot} />}
      <path className="drawing-pen" d={line} strokeWidth={pen} />
    </svg>
  );
}
