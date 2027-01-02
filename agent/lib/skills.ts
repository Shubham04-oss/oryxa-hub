// The skills that a person's agents can use: ours, which are the folders in `skills/`, and the copies that the
// person made of their own (docs/schema.md, `skill`). No refusal here quotes one: eve logs what a tool throws.
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import * as z from "zod";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { transaction } from "#lib/db.ts";
import {
  MAIN_FILE,
  MOST_FILES,
  MOST_IN_ALL,
  MOST_IN_FILE,
  SKILL_NAME,
  type Skill,
  type SkillFile,
  skillIn,
} from "#lib/skill-file.ts";
import { hashOf } from "#lib/skill-hash.ts";

const MOST_SKILLS = 50;

/** Not by this file's own address, as eve bundles it: the hub starts in the project's folder. */
const FOLDER = join(process.cwd(), "skills");
type Ours = Skill & { files: SkillFile[] };

async function readOurs(): Promise<Ours[]> {
  const folders = (await readdir(FOLDER, { withFileTypes: true })).filter((one) =>
    one.isDirectory(),
  );
  return Promise.all(
    folders.map(async ({ name }) => {
      const folder = join(FOLDER, name);
      const entries = await readdir(folder, { withFileTypes: true, recursive: true });
      const files = await Promise.all(
        entries
          .filter((entry) => entry.isFile())
          .map(async (entry) => {
            const path = join(entry.parentPath, entry.name);
            return {
              path: relative(folder, path).replaceAll(sep, "/"),
              text: await readFile(path, "utf8"),
            };
          }),
      );
      const skill = skillIn(files.find(({ path }) => path === MAIN_FILE)?.text ?? "", name);
      if (skill?.name !== name) throw new Error(`skills/${name} does not say what it is`);
      return { ...skill, files };
    }),
  );
}
let read: Promise<Ours[]> | undefined;
/** Read once, as they change only with a deploy. */
export function ours(): Promise<Ours[]> {
  read ??= readOurs().catch((error) => {
    read = undefined;
    throw error;
  });
  return read;
}

const skillNotFound = () => refuse(404, "skill_not_found", "You have no such skill.");

type Row = { name: string; description: string | null; hash: string | null };
/** What they have, by name. Without a description it is one of ours. */
const rowsOf = (person: Person) =>
  transaction(person, (query) =>
    query<Row>("select name, description, hash from skill where removed_at is null order by name"),
  );

/** What an agent is told of. Where teammates read along, a person's own copies are left out. */
export async function skillsOf(person: Person, isShared: boolean): Promise<Skill[]> {
  const rows = await rowsOf(person);
  if (!rows.length) return [];
  const all = await ours();
  return rows.flatMap(({ name, description }) => {
    if (description !== null) return isShared ? [] : [{ name, description }];
    // One that we took back is gone for everybody.
    const one = all.find((our) => our.name === name);
    return one ? [{ name, description: one.description }] : [];
  });
}

/** One file of a skill they have, and the paths of its others. */
export async function readSkill(
  person: Person,
  name: string,
  isShared: boolean,
  path = MAIN_FILE,
): Promise<{ text: string; files: string[] }> {
  const [row] = await transaction(person, (query) =>
    query<{ files: SkillFile[] | null }>(
      "select files from skill where name = $1 and removed_at is null",
      [name],
    ),
  );
  if (!row || (row.files && isShared)) throw skillNotFound();
  const files = row.files ?? (await ours()).find((one) => one.name === name)?.files;
  if (!files) throw skillNotFound();
  const file = files.find((one) => one.path === path);
  if (!file) throw refuse(404, "skill_file_not_found", "That skill has no such file.");
  return {
    text: file.text,
    files: files.flatMap((one) => (one.path === path ? [] : one.path)).sort(),
  };
}

/** For the page: all of ours, and their own copies. */
export async function listSkills(person: Person) {
  const [rows, all] = await Promise.all([rowsOf(person), ours()]);
  return {
    ours: all.map(({ name, description }) => ({
      ...{ name, description },
      installed: rows.some((row) => row.name === name && row.description === null),
    })),
    own: rows.filter((row) => row.description !== null),
  };
}

/** Keeps one of ours, or with `copy` the person's own, which takes the place of whatever has its name. */
async function keep(person: Person, name: string, copy?: Skill & { files: SkillFile[] }) {
  await transaction(person, async (query) => {
    const rows = await query<Row>(
      "select name, description from skill where removed_at is null and name = $1",
      [name],
    );
    const [had] = rows;
    if (!copy && had?.description) {
      throw refuse(409, "own_skill", "You have a skill of your own with that name.");
    }
    const [{ n } = { n: 0 }] = await query<{ n: number }>(
      "select count(*)::int as n from skill where removed_at is null",
    );
    // ponytail: two at the same moment can make it one more, which harms nothing.
    if (!had && n >= MOST_SKILLS) {
      throw refuse(409, "too_many_skills", `You can have ${MOST_SKILLS} skills. Remove one first.`);
    }
    await query(
      `insert into skill (org_id, person_id, name, description, files, hash)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (person_id, name) do update
         set description = excluded.description, files = excluded.files, hash = excluded.hash,
             updated_at = now(), removed_at = null`,
      [
        ...[person.orgId, person.personId, name, copy?.description ?? null],
        ...(copy ? [JSON.stringify(copy.files), hashOf(copy.files)] : [null, null]),
      ],
    );
  });
}

export async function installSkill(person: Person, name: string): Promise<void> {
  if (!(await ours()).some((one) => one.name === name)) throw skillNotFound();
  await keep(person, name);
}

/** From the skill's own folder, and never out of it: an agent may save it under this path. */
const isPath = (path: string) =>
  path.length <= 200 &&
  !/[\\\p{Cc}]/u.test(path) &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
/** What the database takes: no NUL, and no half of a letter. */
const isStorable = (text: string) => !text.includes("\0") && text.isWellFormed();
const Files = z
  .array(
    z.strictObject({
      path: z.string().refine(isPath).refine(isStorable),
      text: z.string().max(MOST_IN_FILE).refine(isStorable),
    }),
  )
  .max(MOST_FILES)
  .refine((files) => new Set(files.map(({ path }) => path)).size === files.length)
  .refine((files) => files.reduce((sum, { text }) => sum + text.length, 0) <= MOST_IN_ALL);

/** `files` are as the page sent them. */
export async function copySkill(person: Person, name: string, files: unknown): Promise<void> {
  const { data } = Files.safeParse(files);
  const main = data?.find(({ path }) => path === MAIN_FILE);
  const skill = main && skillIn(main.text, name);
  if (!data || skill?.name !== name || !SKILL_NAME.test(name)) {
    throw refuse(400, "invalid_skill", "The hub cannot keep that skill.");
  }
  await keep(person, name, { ...skill, files: data });
}

/** Also of one that is gone already. */
export async function removeSkill(person: Person, name: string): Promise<void> {
  await transaction(person, (query) =>
    query(
      `update skill set description = null, files = null, hash = null, updated_at = now(), removed_at = now()
        where name = $1 and removed_at is null`,
      [name],
    ),
  );
}
