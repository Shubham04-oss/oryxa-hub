import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8");
/** The script of this step of deploy.yml, as the workflow runs it. */
const script = (name: string) =>
  workflow
    .split(`- name: ${name}`)[1]
    ?.split(/\n {8}run: \|\n/)[1]
    ?.split(/\n(?! {10}|\n)/)[0]
    ?.replaceAll(/^ {10}/gm, "");
const step = script("Prepare the database, then roll");
const look = script("Look whether the hub would change");

describe("a deploy rolls the subscribers, then the hub", () => {
  let dir = "";
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "deploy-"));
    // ECS, as the step asks it: each look at a service is the next of SHOWS, and the last one stays.
    writeFileSync(
      join(dir, "aws"),
      `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const [, command, ...rest] = process.argv.slice(2);
const of = (flag) => rest[rest.indexOf(flag) + 1];
const service = of("--service") ?? of("--services");
const calls = process.env.RUNNER_TEMP + "/calls";
if (command === "update-service") {
  appendFileSync(calls, "update " + of("--service") + "\\n");
  console.log("new");
} else if (command === "describe-services") {
  const looks = readFileSync(calls, "utf8").split("\\n").filter((line) => line === "look " + of("--services")).length;
  appendFileSync(calls, "look " + of("--services") + "\\n");
  const shows = JSON.parse(process.env.SHOWS)[of("--services")];
  console.log(JSON.stringify(shows[Math.min(looks, shows.length - 1)]));
} else if (command === "describe-task-definition") console.log('{"containerDefinitions":[{}]}');
else if (command === "describe-tasks") console.log("0");
else console.log("arn");
`,
      { mode: 0o755 },
    );
    writeFileSync(join(dir, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
  });
  after(() => rmSync(dir, { recursive: true }));

  /** What ECS says of a service: its new deployment, and the old one while there is one. */
  const shows = (rolloutState: string, running: number, old?: number, failedTasks = 0) => [
    { id: "new", rolloutState, runningCount: running, failedTasks },
    ...(old === undefined
      ? []
      : [{ id: "old", rolloutState: "COMPLETED", runningCount: old, failedTasks: 0 }]),
  ];
  const starting = shows("IN_PROGRESS", 0, 1);
  const nobody = shows("IN_PROGRESS", 0, 0);
  const beside = shows("IN_PROGRESS", 1, 1);
  const takenOver = shows("IN_PROGRESS", 1, 0);
  const done = shows("COMPLETED", 1);
  const failed = shows("FAILED", 0, 1, 3);

  function deploy(events: unknown[], hub: unknown[]) {
    assert.ok(step);
    writeFileSync(join(dir, "calls"), "");
    const { status } = spawnSync("bash", ["-e", "-c", step], {
      encoding: "utf8",
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        NAME: "hub",
        IMAGE: "image",
        NETWORK: "network",
        RUNNER_TEMP: dir,
        SHOWS: JSON.stringify({ events, hub }),
      },
    });
    return { status, calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n") };
  }

  test("the hub waits for the new subscribers alone, and both are followed to the end", () => {
    const { status, calls } = deploy(
      [starting, nobody, beside, takenOver, takenOver, done],
      [nobody, takenOver, done],
    );
    assert.equal(status, 0);
    assert.deepEqual(calls, [
      "update events",
      ...Array(4).fill("look events"),
      "update hub",
      ...Array(3).fill("look hub"),
      ...Array(2).fill("look events"),
    ]);
  });

  test("new subscribers that fail leave the hub as it is", () => {
    const { status, calls } = deploy([starting, failed], [done]);
    assert.equal(status, 1);
    assert.ok(!calls.includes("update hub"));
  });

  test("once one of their tasks failed, the hub waits until ECS calls them completed", () => {
    const again = shows("IN_PROGRESS", 1, 0, 1);
    const { status, calls } = deploy([again, again, done], [done]);
    assert.equal(status, 0);
    assert.equal(calls.indexOf("update hub"), 4);
  });

  test("subscribers that fail after all, or a hub that does, fail the deploy", () => {
    assert.equal(deploy([takenOver, failed], [done]).status, 1);
    assert.equal(deploy([takenOver, done], [takenOver, failed]).status, 1);
  });

  test("subscribers that never take over leave the hub as it is", () => {
    const { status, calls } = deploy([beside], [done]);
    assert.equal(status, 1);
    assert.ok(!calls.includes("update hub"));
  });
});

describe("a merge that changes nothing in the hub's image leaves the hub running", () => {
  let dir = "";
  let main = "";
  let runs = "";
  const git = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync("git", args, { cwd: main, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  /** A commit on main that changes these files. */
  const merge = (...files: string[]) => {
    for (const file of files) {
      mkdirSync(dirname(join(main, file)), { recursive: true });
      writeFileSync(join(main, file), `${Math.random()}\n`, { flag: "a" });
    }
    git("add", "--all");
    git("commit", "--quiet", "--message", "a merge");
    return git("rev-parse", "HEAD");
  };
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "deploy-"));
    main = join(dir, "main");
    mkdirSync(main);
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.name", "test");
    git("config", "user.email", "test@example.com");
    cpSync(new URL("../.dockerignore", import.meta.url), join(main, ".dockerignore"));
    merge("docs/old.md");
    runs = merge("agent/agent.ts", "agent/instructions.md", "pnpm-lock.yaml", "web/src/app.tsx");
    // ECS, as the step asks it: REVISIONS holds each task's newest one, RUNS the one that a service runs.
    writeFileSync(
      join(dir, "aws"),
      `#!${process.execPath}
const [, command, ...rest] = process.argv.slice(2);
const of = (flag) => rest[rest.indexOf(flag) + 1];
if (command === "describe-services") {
  const now = JSON.parse(process.env.RUNS)[of("--services")];
  console.log(JSON.stringify([{ status: "ACTIVE", taskDefinition: "older" }, { status: "PRIMARY", taskDefinition: now }]));
} else if (command === "describe-task-definition") {
  const [taskDefinitionArn, image] = JSON.parse(process.env.REVISIONS)[of("--task-definition")] ?? process.exit(254);
  console.log(JSON.stringify({ taskDefinitionArn, containerDefinitions: [{ image }, { image: "cloudflared" }] }));
} else process.exit(1);
`,
      { mode: 0o755 },
    );
  });
  after(() => rmSync(dir, { recursive: true }));

  /** What the step says to the next ones once main is this far, by what ECS runs and has. */
  function looks(ecs: { revisions?: object; runs?: object } = {}) {
    assert.ok(look);
    const at = mkdtempSync(join(dir, "checkout-"));
    const output = join(at, "..", "output");
    writeFileSync(output, "");
    // As actions/checkout leaves it: main's newest commit, and none before it.
    git("clone", "--quiet", "--depth=1", `file://${main}`, at);
    const image = `1.dkr.ecr.ap-south-1.amazonaws.com/hub/hub:${runs}`;
    spawnSync("bash", ["-e", "-c", look], {
      cwd: at,
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        NAME: "hub",
        GITHUB_OUTPUT: output,
        RUNS: JSON.stringify({ hub: "hub:7", events: "events:5", ...ecs.runs }),
        REVISIONS: JSON.stringify({
          "hub-hub": ["hub:7", image],
          "hub-events": ["events:5", image],
          "hub-migrate": ["migrate:9", image],
          ...ecs.revisions,
        }),
      },
    });
    return readFileSync(output, "utf8");
  }
  /** Goes back to the files that the hub runs. */
  const again = () => git("reset", "--quiet", "--hard", runs);

  test("the Mac app, the web app, tests, docs and infra are not the hub's", () => {
    again();
    merge("desktop/src/main.ts", "web/src/app.tsx", "test/hub.test.ts", "docs/deploy.md");
    merge("infra/envs/dev/ecs.tf", ".github/workflows/ci.yml", "vm/Dockerfile", "web/.env.example");
    assert.equal(looks(), "same=true\n");
  });

  test("anything in its image is, also some merges ago", () => {
    for (const file of ["agent/agent.ts", "agent/docs/web.ts", "pnpm-lock.yaml", "Dockerfile"]) {
      again();
      merge(file);
      merge("web/src/app.tsx");
      assert.equal(looks(), "", file);
    }
    again();
    writeFileSync(join(main, "agent/agent.ts"), "");
    git("rm", "--quiet", "--force", "agent/instructions.md");
    merge();
    assert.equal(looks(), "", "one that is gone");
  });

  test("a change of what the image leaves out deploys, and a list it can't read always does", (t) => {
    const before = runs;
    t.after(() => {
      runs = before;
    });
    again();
    writeFileSync(join(main, ".dockerignore"), "docs\n\n# a word\n");
    runs = merge();
    merge("agent/agent.ts");
    assert.equal(looks(), "", "an empty line leaves nothing out");
    again();
    merge("docs/deploy.md");
    assert.equal(looks(), "same=true\n");
    writeFileSync(join(main, ".dockerignore"), "docs\n!docs/kept.md\n");
    runs = merge();
    merge("docs/kept.md");
    assert.equal(looks(), "");
    writeFileSync(join(main, ".dockerignore"), "docs\nweb\n");
    assert.ok(merge());
    assert.equal(looks(), "");
  });

  test("what an apply changed, or a deploy that failed left behind, goes out", () => {
    again();
    const image = `1.dkr.ecr.ap-south-1.amazonaws.com/hub/hub:${runs}`;
    assert.equal(looks(), "same=true\n");
    assert.equal(looks({ revisions: { "hub-hub": ["hub:8", image] } }), "");
    assert.equal(looks({ revisions: { "hub-events": ["events:6", image] } }), "");
    // The migrations' task, whose apply names an older image, of the same files even.
    const later = `hub/hub:${merge("docs/later.md")}`;
    const both = { "hub-hub": ["hub:7", later], "hub-events": ["events:5", later] };
    assert.equal(
      looks({ revisions: { ...both, "hub-migrate": ["migrate:9", later] } }),
      "same=true\n",
    );
    assert.equal(looks({ revisions: { ...both, "hub-migrate": ["migrate:10", image] } }), "");
    assert.equal(looks({ runs: { hub: "hub:6" } }), "", "rolled back");
  });

  test("no answer from AWS, or a commit that git no longer has, deploys", () => {
    again();
    assert.equal(looks({ revisions: { "hub-hub": undefined } }), "");
    const gone = `hub/hub:${"0".repeat(40)}`;
    const revisions = Object.fromEntries(
      ["hub:7", "events:5", "migrate:9"].map((arn) => [`hub-${arn.split(":")[0]}`, [arn, gone]]),
    );
    assert.equal(looks({ revisions }), "");
  });

  test("only a plain yes skips the steps that deploy, and never one started by hand", () => {
    const steps =
      workflow
        .split("\n  deploy:\n")[1]
        ?.split(/\n {6}- /)
        .slice(1) ?? [];
    const at = steps.findIndex((one) => one.startsWith("name: Look whether the hub would change"));
    assert.match(steps[at] ?? "", /\n {8}if: github.event_name != 'workflow_dispatch'\n/);
    assert.match(steps[at] ?? "", /\n {8}continue-on-error: true\n/);
    const after = steps.slice(at + 1);
    assert.equal(after.length, 3);
    for (const one of after) assert.match(one, /if: steps\.look\.outputs\.same != 'true'\n/);
  });
});
