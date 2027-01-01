// A command on the person's cloud computer, whole before it may run, and what it said once it has.
import { field, howBad } from "../tool-row.tsx";
import { lasted } from "../work-time.tsx";
import { formatToolArgs, plainly } from "./args.ts";
import { ArgRows, type Doing, Facts, Result } from "./result.tsx";

/** The end of what it printed is where it says how it went. */
const MOST_LINES = 8;
function endOf(output: unknown): readonly string[] {
  const all = ["stdout", "stderr"].map((key) => String(field(output, key) ?? "").trim());
  const lines = all.filter(Boolean).join("\n").split("\n").filter(Boolean);
  return lines.length > MOST_LINES ? ["…", ...lines.slice(-MOST_LINES)] : lines;
}

export function Command({ doing }: { doing: Doing }) {
  const { input, output, is, took, asked } = doing;
  const command = plainly(String(field(input, "command") ?? ""));
  const [folder, network] = [field(input, "cwd"), field(input, "network")];
  const isOnline = network === true;
  const isPlace = typeof folder === "string";
  const [title, word] = {
    // The Inbox has the command alone, and the hub's own question for the folder and the internet.
    asks: [network === undefined && asked ? asked.title : "Run this command?", "Not run yet"],
    works: ["Running a command", "Running"],
    done: ["Ran a command", took === undefined || took < 1000 ? "Done" : `Done in ${lasted(took)}`],
    failed: ["The command stopped", howBad(output) ?? "Did not work"],
    left: ["The command did not run", "Not run"],
  }[is];
  const rest = formatToolArgs(input).filter(
    ({ key }) =>
      key !== "command" &&
      !(key === "cwd" && isPlace) &&
      !(key === "network" && typeof network === "boolean"),
  );
  return (
    <Result
      is={is}
      label="A command on the cloud computer"
      icon="terminal"
      title={title}
      line={isPlace ? `On the cloud computer, in ${plainly(folder)}` : "On the cloud computer"}
      word={word}
      facts={isOnline && <Facts pills facts={[{ icon: "globe", says: "Goes on the internet" }]} />}
      asked={asked}
    >
      <div className="result-code selectable">
        <p>
          <span aria-hidden="true">$</span>
          <code>{command}</code>
        </p>
        {endOf(output).map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line has no other name than its place.
          <p key={index} className="result-said">
            {line}
          </p>
        ))}
      </div>
      <ArgRows rows={rest} />
      {doing.why && <p className="result-line">{doing.why}</p>}
    </Result>
  );
}
