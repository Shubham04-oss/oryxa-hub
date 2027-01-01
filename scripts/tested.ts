// For ci.yml, on a push to main: prints `already=true` if the pull request's own ci passed on exactly these
// files. Anything else, an error included, prints nothing, and every check runs.
import { execFileSync } from "node:child_process";

const github = (path: string) =>
  JSON.parse(
    execFileSync("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY}/${path}`], {
      encoding: "utf8",
    }),
  );

const { commit, parents } = github(`commits/${process.env.GITHUB_SHA}`);
const branch = parents[1].sha;
type Run = { id: number; head_sha: string; status: string; conclusion: string; html_url: string };
const { workflow_runs: runs }: { workflow_runs: Run[] } = github(
  `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${branch}`,
);
// A run leaves this behind, named by the files it tested: the branch merged into main as it was then.
const { artifacts }: { artifacts: { workflow_run: { id: number } }[] } = github(
  `actions/artifacts?name=tested-${commit.tree.sha}`,
);
const same = runs.find((run) => artifacts.some((left) => left.workflow_run.id === run.id));
// All of them: one that failed is a doubt, whatever another says.
const passed = runs.every(
  (run) => run.head_sha === branch && run.status === "completed" && run.conclusion === "success",
);
if (same && passed) {
  console.error(`Passed already: ${same.html_url}`);
  console.log("already=true");
}
