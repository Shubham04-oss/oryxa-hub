import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

/** The script of deploy.yml's step that rolls, as the workflow runs it. */
const step = /name: Prepare the database, then roll[\s\S]*?\n {8}run: \|\n([\s\S]*)/
  .exec(readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8"))?.[1]
  ?.split(/\n(?! {10}|\n)/)[0]
  ?.replaceAll(/^ {10}/gm, "");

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
