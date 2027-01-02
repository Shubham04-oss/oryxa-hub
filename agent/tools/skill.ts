import { defineTool } from "eve/tools";
import * as z from "zod";
import { sharedIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { inWords } from "#lib/document.ts";
import { PART, partOf } from "#lib/part.ts";
import { readSkill } from "#lib/skills.ts";

// It only reads what the person chose to have, so it never asks. What a skill has an agent do is asked about
// as always. Not eve's own skills: those are announced among the person's messages, and one with files would
// start a cloud computer (docs/superpowers/specs/2027-01-02-skills-design.md).
export default defineTool({
  description:
    "Reads one of the skills that the person has, which are listed under Skills in what you can use: the steps " +
    `for one kind of work. You get its SKILL.md, ${inWords(PART)} characters at a time, and the paths of its other ` +
    "files. Read one of those with `file` when the steps send you to it. To run a script of a skill, save its " +
    "text where you work, and run that as any other command.",
  inputSchema: z.strictObject({
    name: z.string().describe("The skill's name, as it is listed."),
    file: z.string().optional().describe("The path of another file of it. Without, its SKILL.md."),
    from: z
      .int()
      .min(0)
      .optional()
      .describe("The `next` of the part before, when a file is too long for one."),
  }),
  label: { start: () => "Reading a skill", complete: () => "Read a skill" },
  async execute({ name, file, from }, ctx) {
    const { current } = ctx.session.auth;
    const person = personOf(current);
    if (!person) throw new Error("Only a signed-in person's agent has skills.");
    const { text, files } = await readSkill(person, name, sharedIn(current) !== null, file);
    return { skill: name, ...(files.length > 0 && { files }), ...partOf(text, from) };
  },
});
