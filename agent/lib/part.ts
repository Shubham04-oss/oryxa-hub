// A long text, a part at a time, as the tools here and the Mac app's (desktop/) give one to a model.

/** As much as is read at once: Codex keeps only some 10,000 tokens of a tool's answer. */
export const PART = 20_000;

/** So much of a text from there on, and where the next part begins if there is one. */
export function partOf(text: string, from = 0): { text: string; next?: number } {
  const end = from + PART;
  // Not between the two halves of a letter such as an emoji: the next part has it whole.
  const next = /[\ud800-\udbff]/.test(text.charAt(end - 1)) ? end - 1 : end;
  return {
    // It may be told to begin inside one: half a letter would break every later call to the model.
    text: text.slice(from, next).replace(/\p{Cs}/gu, "\ufffd"),
    ...(next < text.length && { next }),
  };
}
