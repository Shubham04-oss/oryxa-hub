// What a skill is by its files: a SKILL.md, whose header has its name and says when to use it, and the texts
// beside it (agentskills.io). Pure, and shared: the hub and the Mac app (desktop/) read one the same way.
import { createHash } from "node:crypto";

/** `path` is from the skill's folder, with "/". */
export type SkillFile = { path: string; text: string };
export type Skill = { name: string; description: string };

export const MAIN_FILE = "SKILL.md";
export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LONGEST_NAME = 64;
const LONGEST_DESCRIPTION = 1_024;
/** What a copy may have at most, and each of its files. */
export const MOST_FILES = 100;
export const MOST_IN_FILE = 200_000;
export const MOST_IN_ALL = 1_000_000;

const ONLY_ASKED = " (Only when the person names it.)";

/** As the name of a folder can be, and nothing else: it stands in lists, addresses and tool calls. */
const plainName = (name = "") =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, LONGEST_NAME)
    .replace(/-$/, "");

/**
 * The values at the edge of a header. Not YAML: people write `description: Use when: …`, which YAML refuses
 * and every app that has skills takes. Lists and nested values come out as one line, which nobody reads.
 */
function headerOf(text: string): Map<string, string> | null {
  const [, header] = /^\ufeff?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)/s.exec(text) ?? [];
  if (header === undefined) return null;
  const values = new Map<string, string>();
  let key = "";
  for (const line of header.split(/\r?\n/)) {
    const [, name, value = ""] = /^([\w-]+):(?:\s+(.*))?$/.exec(line) ?? [];
    if (name) {
      key = name;
      // `>` and `|` only say that the lines below are the text.
      values.set(key, /^[>|][-+\d]*\s*$/.test(value) ? "" : value.trim());
    } else if (key && /^\s/.test(line)) values.set(key, `${values.get(key)} ${line.trim()}`.trim());
  }
  return values;
}

function unquoted(value = ""): string {
  if (/^'.*'$/s.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  if (!/^".*"$/s.test(value)) return value;
  try {
    return String(JSON.parse(value));
  } catch {
    return value.slice(1, -1);
  }
}

/** The skill that a SKILL.md describes; null when it does not say what it is for. */
export function skillIn(text: string, folder: string): Skill | null {
  const header = headerOf(text);
  const name = plainName(unquoted(header?.get("name"))) || plainName(folder);
  // One line: no description can look like another line of the list, or a heading.
  const says = unquoted(header?.get("description"))
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .trim();
  if (!name || !says) return null;
  // One with such a header does something that its author wants nobody but the person to begin.
  const more = header?.get("disable-model-invocation") === "true" ? ONLY_ASKED : "";
  return { name, description: cut(says, LONGEST_DESCRIPTION - more.length) + more };
}

/** Never half a letter such as an emoji: a model's service refuses one. */
const cut = (text: string, most: number) =>
  text.length <= most ? text : `${text.slice(0, most - 1).replace(/[\ud800-\udbff]$/, "")}…`;

/** The characters that all descriptions together may take of every turn. */
export const LISTED = 12_000;

/** The lines that tell an agent of them. The longest are cut first when there is too much. */
export function skillLines(skills: readonly Skill[]): string[] {
  let [left, each] = [LISTED, LONGEST_DESCRIPTION];
  const lengths = skills.map(({ description }) => description.length).sort((a, b) => a - b);
  for (const [n, length] of lengths.entries()) {
    each = Math.floor(left / (lengths.length - n));
    if (length > each) break;
    left -= length;
    each = LONGEST_DESCRIPTION;
  }
  return skills.map(({ name, description }) => `- \`${name}\`: ${cut(description, each)}`);
}

/** Whether two have the same texts, without comparing these. */
export const hashOf = (files: readonly SkillFile[]): string =>
  createHash("sha256")
    .update(
      JSON.stringify(
        files.map(({ path, text }) => [path, text]).sort(([a = ""], [b = ""]) => (a < b ? -1 : 1)),
      ),
    )
    .digest("hex");
