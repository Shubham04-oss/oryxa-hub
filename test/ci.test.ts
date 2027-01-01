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
  const RUNS = "repos/o/r/actions/workflows/ci.yml/runs?event=pull_request&head_sha=branch";
  const LEFT = "repos/o/r/actions/artifacts?name=tested-files";
  const run = { id: 1, head_sha: "branch", status: "completed", conclusion: "success" };
  const passed = {
    [COMMIT]: { commit: { tree: { sha: "files" } }, parents: [{ sha: "main" }, { sha: "branch" }] },
    [RUNS]: { workflow_runs: [run] },
    [LEFT]: { artifacts: [{ workflow_run: { id: 1 } }] },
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

  const runs = (...all: object[]) => ({ ...passed, [RUNS]: { workflow_runs: all } });
  const left = (...ids: number[]) => ({
    ...passed,
    [LEFT]: { artifacts: ids.map((id) => ({ workflow_run: { id } })) },
  });
  const doubts: Record<string, object> = {
    "GitHub does not answer": {},
    "nor for the runs": { ...passed, [RUNS]: undefined },
    "nor for what they left": { ...passed, [LEFT]: undefined },
    "a push that merges nothing": {
      ...passed,
      [COMMIT]: { ...passed[COMMIT], parents: [{ sha: "branch" }] },
    },
    "no run of that commit": runs(),
    "no run had these files": left(),
    "only another commit's run had them": left(2),
    "the run is another commit's": runs({ ...run, head_sha: "older" }),
    "it failed": runs({ ...run, conclusion: "failure" }),
    "it was cancelled": runs({ ...run, conclusion: "cancelled" }),
    "it was skipped": runs({ ...run, conclusion: "skipped" }),
    "it runs again": runs({ ...run, status: "in_progress" }),
    "another run of it failed": runs(run, { ...run, id: 2, conclusion: "failure" }),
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
  const run = [...ci.matchAll(/^ {6}- run: PART=(\w+) xvfb-run .* src\/browser\.electron\.ts$/gm)];
  assert.deepEqual(
    run.map(([, part]) => part),
    parts,
  );
});
