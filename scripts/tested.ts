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
// ci.yml leaves this behind on a pull request, named by the files it tested: the branch merged into main.
const { artifacts } = github(`actions/artifacts?name=tested-${commit.tree.sha}`);
const runs = artifacts.map((left: { workflow_run: { id: number } }) =>
  github(`actions/runs/${left.workflow_run.id}`),
);
const passed = runs.every(
  (run: Record<string, unknown>) =>
    run.path === ".github/workflows/ci.yml" &&
    run.event === "pull_request" &&
    run.head_sha === parents[1]?.sha &&
    run.status === "completed" &&
    run.conclusion === "success",
);
if (runs.length > 0 && passed) {
  console.error(`Passed already: ${runs[0].html_url}`);
  console.log("already=true");
}
