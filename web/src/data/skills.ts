// The skills that the person's agents can use (docs/design.md, "Skills"): ours to install, and the copies of
// their own that they keep in the hub.
import { NotAvailable } from "../ui.tsx";
import { HubError } from "./auth.ts";
import { hub } from "./hub.ts";

type Skill = { name: string; description: string };
export type Skills = {
  ours: readonly (Skill & { installed: boolean })[];
  /** `hash` is another once a text in it is. */
  own: readonly (Skill & { hash: string })[];
};

/** Throws NotAvailable on a hub that has none yet. */
export async function listSkills(): Promise<Skills> {
  try {
    return await hub<Skills>("GET", "skills");
  } catch (error) {
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  }
}

const at = (name: string) => `skills/${encodeURIComponent(name)}`;
/** Each answers with what they have then. */
export const installSkill = (name: string) => hub<Skills>("PUT", at(name), {});
/** Keeps the person's own, as the Mac app handed it over. */
export const copySkill = (name: string, files: readonly { path: string; text: string }[]) =>
  hub<Skills>("PUT", at(name), { files });
export const removeSkill = (name: string) => hub<Skills>("DELETE", at(name));
