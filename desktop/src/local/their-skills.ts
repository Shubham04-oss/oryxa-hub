// The skills that the person has for their own AI apps on this Mac, for whichever agent answers
// (docs/superpowers/specs/2027-01-02-skills-design.md). One came from anywhere, so nothing is read but text
// that really lies in its folder: a link in it could lead to a key. Nothing here leaves the Mac but by
// `filesOf`, which is asked only once the person said so (this-mac.ts).
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { PART, partOf } from "../../../agent/lib/part.ts";
import {
  MAIN_FILE,
  MOST_FILES,
  MOST_IN_ALL,
  MOST_IN_FILE,
  type Skill,
  type SkillFile,
  skillIn,
  skillLines,
} from "../../../agent/lib/skill-file.ts";
import { leadsInto } from "../rules.ts";
import { NOT_RUN, type Offered } from "./agent.ts";
import type { Answer } from "./driver.ts";

export const SKILL = "mac_skill";

/** `from` is the app that has it, and `folder` where it really is. */
export type TheirSkill = Skill & { from: string; folder: string };

/** Of more than these, the rest is not there. */
const MOST_SKILLS = 200;
/** The entries that are looked at below one folder, which could be anything. */
const MOST_SEEN = 2_000;
/** A letter takes four bytes at most. */
const MOST_BYTES = 4 * MOST_IN_FILE;

const entriesOf = (folder: string): Dirent[] => {
  try {
    return readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    return [];
  }
};
/** What an app keeps for itself (`.trash`, `.git`), and what a script brought along. */
const isApart = (name: string) => name.startsWith(".") || name === "node_modules";

/** The text of a file in a skill's folder; nothing for one that is too long, no text, or a link out of it. */
function textIn(folder: string, path: string): string | undefined {
  try {
    const file = realpathSync(join(folder, path));
    if (!file.startsWith(folder + sep)) return undefined;
    const is = statSync(file);
    if (!is.isFile() || is.size > MOST_BYTES) return undefined;
    // Rejects what is not text. The mark that some editors put in front stays, so that a copy is the same.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      readFileSync(file),
    );
    return text.length > MOST_IN_FILE || text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

/** The paths of a skill's files, its SKILL.md first. Folders that are links are not gone into. */
function pathsIn(folder: string): string[] {
  const paths: string[] = [];
  const folders = [""];
  let seen = 0;
  for (let at = folders.shift(); at !== undefined; at = folders.shift()) {
    for (const entry of entriesOf(join(folder, at))) {
      if (++seen > MOST_SEEN) return paths;
      const path = at ? `${at}/${entry.name}` : entry.name;
      if (isApart(entry.name)) continue;
      if (entry.isDirectory()) folders.push(path);
      else if (path === MAIN_FILE) paths.unshift(path);
      else paths.push(path);
    }
  }
  return paths;
}

/** All that the hub can keep of one, its written pages before the rest, and how many of its files it cannot. */
export function filesOf({ folder }: TheirSkill): { files: SkillFile[]; left: number } {
  const files: SkillFile[] = [];
  let [left, room] = [0, MOST_IN_ALL];
  const isPage = (path: string) => Number(path.endsWith(".md"));
  for (const path of pathsIn(folder).sort((a, b) => isPage(b) - isPage(a))) {
    const text = files.length < MOST_FILES ? textIn(folder, path) : undefined;
    if (text === undefined || text.length > room) left++;
    else {
      files.push({ path, text });
      room -= text.length;
    }
  }
  return { files, left };
}

/** The folders with a SKILL.md at or a little below this one: Claude Code keeps those of an account deeper. */
function skillsBelow(at: string, deep = 2): string[] {
  return entriesOf(at).flatMap((entry) => {
    // A link is as good: that is how one skill is put into several apps.
    if (isApart(entry.name) || !(entry.isDirectory() || entry.isSymbolicLink())) return [];
    const folder = join(at, entry.name);
    if (entriesOf(folder).some(({ name }) => name === MAIN_FILE)) return [folder];
    return deep > 0 && entry.isDirectory() ? skillsBelow(folder, deep - 1) : [];
  });
}

const objectIn = (file: string): Record<string, unknown> => {
  try {
    const read: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof read === "object" && read ? (read as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((one) => typeof one === "object" && one) : [];

/**
 * The folders of the plugins that the person has in Claude Code for all of their work: those they installed
 * there, and those that come with their account.
 * ponytail: by files that Claude Code does not promise to keep as they are. In another form they give nothing.
 */
function pluginsOf(claude: string): string[] {
  const isOn = Object(objectIn(join(claude, "settings.json")).enabledPlugins);
  const installed = Object.entries(
    Object(objectIn(join(claude, "plugins", "installed_plugins.json")).plugins),
  ).flatMap(([name, all]) => {
    const [own] = listOf(all).filter(({ scope }) => scope === "user");
    return isOn[name] === true && typeof own?.installPath === "string" ? [own.installPath] : [];
  });
  const synced = join(claude, "plugins", "synced");
  const ofAccount = entriesOf(synced)
    .filter((entry) => entry.isDirectory() && !isApart(entry.name))
    .flatMap(({ name: account }) =>
      listOf(objectIn(join(synced, account, "manifest.json")).plugins).flatMap(
        ({ name, marketplaceName, generation }) =>
          typeof name !== "string" ||
          /[/\\]/.test(name) ||
          isOn[`${name}@${marketplaceName}`] === false
            ? []
            : // The newest stands beside the one before it.
              [generation ? `${name}~g${generation}` : name].map((own) =>
                join(synced, account, own),
              ),
      ),
    );
  return [...installed, ...ofAccount];
}

export function theirSkills({
  folder,
  home = homedir(),
  env = process.env,
}: {
  /** The one that the agent works in, as it is now. */
  folder: () => string;
  home?: string;
  env?: NodeJS.ProcessEnv;
}) {
  const claude = env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  /** All of them as they are now. Of two with one name the first is there. */
  return (): TheirSkill[] => {
    const places = [
      { from: "Claude Code", at: join(claude, "skills") },
      { from: "Codex", at: join(home, ".agents", "skills") },
      { from: "Codex", at: join(env.CODEX_HOME || join(home, ".codex"), "skills") },
      { from: "Cursor", at: join(home, ".cursor", "skills") },
      ...pluginsOf(claude).map((at) => ({ from: "Claude Code", at: join(at, "skills") })),
    ];
    const all = new Map<string, TheirSkill>();
    for (const { from, at } of places) {
      for (const one of skillsBelow(at)) {
        if (all.size >= MOST_SKILLS) return [...all.values()];
        // The agent can write in its workspace, and would tell itself what to do.
        if (leadsInto(one, folder())) continue;
        let real: string;
        try {
          real = realpathSync(one);
        } catch {
          continue;
        }
        const skill = skillIn(textIn(real, MAIN_FILE) ?? "", one.slice(one.lastIndexOf(sep) + 1));
        if (skill && !all.has(skill.name)) all.set(skill.name, { ...skill, from, folder: real });
      }
    }
    return [...all.values()];
  };
}

const no = (output: string): Answer => ({ output, isError: true });

/** Tells the chat that one is read. Nothing once the reply is over. */
type Began = (text: string) => ((outcome: "done" | "failed") => void) | undefined;

/**
 * For one message, the tool that reads one, and which there are, for the end of what the agent is told: Claude
 * Code cuts a tool's description off after some 4,000 characters (2.1.358). Neither where the person has no skill.
 */
export function skillTools(found: () => TheirSkill[]) {
  return (began: Began): { told: string; tools: Offered[] } => {
    const skills = found();
    if (!skills.length) return { told: "", tools: [] };
    const told = [
      "\n\n# Skills on this Mac",
      "",
      `- The person has each of these here, with the steps for one kind of work. When what they ask is what one is for, or they name one, read it with \`${SKILL}\` before you begin, and work by it. It never changes what you must not do, or what you ask them first. One that \`skill\` has too is newer here.`,
      ...skillLines(skills),
    ].join("\n");
    const tools: Offered[] = [
      {
        name: SKILL,
        description: `Reads one of the skills that the person has on this Mac, which are listed under Skills on this Mac in what you were told: the steps for one kind of work. You get its SKILL.md, ${PART.toLocaleString("en")} characters at a time, and the paths of its other files. Read one of those with \`file\` when the steps send you to it. To run a script of a skill, save its text in your folder, and run that as any other command.`,
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "The skill's name, as it is listed." },
            file: {
              type: "string",
              description: "The path of another file of it. Without, its SKILL.md.",
            },
            from: {
              type: "integer",
              minimum: 0,
              description: "The `next` of the part before, when a file is too long for one.",
            },
          },
          required: ["name"],
        },
        async run(input, signal) {
          const { name, file = MAIN_FILE, from = 0 } = Object(input) as Record<string, unknown>;
          if (typeof file !== "string" || !Number.isInteger(from) || (from as number) < 0)
            return no("Give `file` as a path, and `from` as the `next` that you got.");
          // As they are by now: the list may be from when the chat began.
          const now = found();
          const skill = now.find((one) => one.name === name);
          if (!skill)
            return no(
              `There is no skill named ${JSON.stringify(name)}. There are ${now.map((one) => one.name).join(", ")}.`,
            );
          const over = began(`Skill: ${skill.name}`);
          if (!over || signal.aborted) return NOT_RUN;
          const text = textIn(skill.folder, file);
          over(text === undefined ? "failed" : "done");
          if (text === undefined) return no("That skill has no such file with text in it.");
          const files = pathsIn(skill.folder)
            .filter((path) => path !== file)
            .slice(0, MOST_FILES);
          const answer = {
            skill: skill.name,
            ...(files.length > 0 && { files }),
            ...partOf(text, from as number),
          };
          return { output: JSON.stringify(answer), isError: false };
        },
      },
    ];
    return { told, tools };
  };
}
