import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

const file = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ci = file(".github/workflows/ci.yml");

describe("a merge to main skips the checks only if its files passed them already", () => {
  // `gh`, answering from ANSWERS; what is not there is an error, as GitHub's own is.
  const bin = mkdtempSync(join(tmpdir(), "gh-"));
  after(() => rmSync(bin, { recursive: true }));
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const answer = JSON.parse(process.env.ANSWERS)[process.argv[3]];
if (!answer) process.exit(1);
console.log(JSON.stringify(answer));`,
    { mode: 0o755 },
  );

  const COMMIT = "repos/o/r/commits/merge";
  const LEFT = "repos/o/r/actions/artifacts?name=tested-files";
  const RUN = "repos/o/r/actions/runs/1";
  const run = {
    path: ".github/workflows/ci.yml",
    event: "pull_request",
    head_sha: "branch",
    status: "completed",
    conclusion: "success",
    html_url: "https://github.com/o/r/actions/runs/1",
  };
  const passed = {
    [COMMIT]: { commit: { tree: { sha: "files" } }, parents: [{ sha: "main" }, { sha: "branch" }] },
    [LEFT]: { artifacts: [{ workflow_run: { id: 1 } }] },
    [RUN]: run,
  };
  const says = (answers: object) =>
    spawnSync(process.execPath, ["scripts/tested.ts"], {
      cwd: new URL("..", import.meta.url),
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}`,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_SHA: "merge",
        ANSWERS: JSON.stringify(answers),
      },
    }).stdout;

  test("the pull request's ci passed on the same files", () => {
    assert.equal(says(passed), "already=true\n");
  });

  const { [COMMIT]: commit } = passed;
  const red = { ...run, conclusion: "failure" };
  const doubts: Record<string, object> = {
    "GitHub does not answer": {},
    "nor for what the runs left": { [COMMIT]: commit },
    "nor for the run": { ...passed, [RUN]: undefined },
    "no run had these files": { ...passed, [LEFT]: { artifacts: [] } },
    "a push that merges nothing": {
      ...passed,
      [COMMIT]: { ...commit, parents: [{ sha: "main" }] },
    },
    "the run was for another commit": { ...passed, [RUN]: { ...run, head_sha: "older" } },
    "it failed": { ...passed, [RUN]: red },
    "it was cancelled": { ...passed, [RUN]: { ...run, conclusion: "cancelled" } },
    "it was skipped": { ...passed, [RUN]: { ...run, conclusion: "skipped" } },
    "it runs again": { ...passed, [RUN]: { ...run, status: "in_progress" } },
    "it was no pull request's": { ...passed, [RUN]: { ...run, event: "push" } },
    "it was another workflow's": { ...passed, [RUN]: { ...run, path: ".github/workflows/x.yml" } },
    "one of two runs failed": {
      ...passed,
      [LEFT]: { artifacts: [{ workflow_run: { id: 1 } }, { workflow_run: { id: 2 } }] },
      "repos/o/r/actions/runs/2": red,
    },
  };
  for (const [doubt, answers] of Object.entries(doubts)) {
    test(`every check runs: ${doubt}`, () => assert.equal(says(answers), ""));
  }

  test("every other job waits for that word, and runs without it", () => {
    const jobs = ci
      .slice(ci.indexOf("\njobs:\n"))
      .split(/\n(?= {2}[\w-]+:\n)/)
      .slice(1);
    const [tested, ...checks] = jobs;
    assert.match(tested ?? "", /^ {2}tested:\n {4}if: github\.event_name == 'push'\n/);
    assert.match(tested ?? "", /\n {4}continue-on-error: true\n/);
    assert.ok(checks.length >= 8);
    for (const job of checks) {
      assert.match(
        job,
        /^ {2}[\w-]+:\n {4}needs: tested\n {4}if: \$\{\{ !cancelled\(\) && needs\.tested\.outputs\.already != 'true' \}\}\n/,
      );
      assert.doesNotMatch(job, /\n {4}continue-on-error/);
    }
  });

  test("a deploy still needs ci to have passed, on main", () => {
    assert.ok(
      file(".github/workflows/deploy.yml").includes(
        "github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push'",
      ),
    );
  });
});

test("ci runs all of `pnpm check`", () => {
  const { lint, typecheck, test: tests, check } = JSON.parse(file("package.json")).scripts;
  assert.equal(check, `${lint} && ${typecheck} && ${tests}`);
  for (const run of ["pnpm lint", "pnpm typecheck"]) assert.ok(ci.includes(`- run: ${run}\n`), run);
  assert.ok(ci.replace(/ --test-shard=.*\}\}(?= )/, "").includes(`- run: ${tests}\n`), "the tests");
});

test("ci runs every part of the Browser's checks", () => {
  const checks = file("desktop/src/browser.electron.ts");
  const parts = [...checks.matchAll(/^ *(?:let )?part\b.* = "(\w+)";$/gm)].map(([, part]) => part);
  assert.ok(parts.length >= 4);
  const run = /^ {8}parts: \[(.+)\]$/m.exec(ci)?.[1]?.split(/,? /);
  assert.deepEqual(run, parts);
});
