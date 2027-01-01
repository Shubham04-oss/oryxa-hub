// Small pieces of a sentence, for every part of the app that says one.

export const oneLine = (words: string) => words.replace(/\s+/g, " ").trim();

const NUMBERS = "no one two three four five six seven eight nine ten eleven twelve".split(" ");
/** 5 as "five", in the middle of a sentence. */
export const inWords = (count: number) => NUMBERS[count] ?? String(count);

export const isEmail = (words: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(words.trim());

export const upper = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** "Ada, Ben and Cy" */
export const inOne = (names: readonly string[]) =>
  new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names);

/** A name as a sentence has it: one longer than a line would push the rest out of sight. */
export const short = (name: string) => (name.length > 28 ? `${name.slice(0, 26).trim()}…` : name);

/** What a person or an agent wrote, inside a sentence: on one line, not longer than one, and in quotes. */
export function quoted(words: string, most = 38): string {
  const line = oneLine(words);
  if (line.length <= most) return `“${line.replace(/[.,;:]+$/, "")}”`;
  const cut = line.slice(0, most);
  // One long word has no place to break, so it is cut where it is.
  const whole = cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut;
  return `“${whole.replace(/[\s.,;:]+$/, "")}…”`;
}
