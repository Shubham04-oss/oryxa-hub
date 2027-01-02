// Another process on the same database, without eve: does what its parent tells it with the hub's own modules.
import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { join, onWord, tellAll } from "#lib/bus.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";

type Asked =
  | { do: "hear" | "tell"; kind: string; body?: unknown }
  /** Has the key for so long, and writes when it began and ended. */
  | { do: "hold"; key: string; ms: number; to: string; name: string };

/** Runs for `ms` under the key, with a line in the file `to` as it begins and as it ends. */
export const hold = (key: string, ms: number, to: string, name: string) =>
  oneAtATime(key, async () => {
    appendFileSync(to, `+${name}\n`);
    await sleep(ms);
    appendFileSync(to, `-${name}\n`);
  });

export async function secondProcess() {
  const child: ChildProcess = fork(import.meta.filename, { env: process.env });
  const said: unknown[] = [];
  child.on("message", (message) => said.push(message));
  await once(child, "message");
  return {
    /** What it heard, and `done` for each thing it was asked that is over. */
    said,
    ask: (asked: Asked) => void child.send(asked),
    async kill() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const gone = once(child, "exit");
      child.kill("SIGKILL");
      await gone;
    },
  };
}

if (import.meta.main) {
  process.on("message", async (asked: Asked) => {
    if (asked.do === "hold") await hold(asked.key, asked.ms, asked.to, asked.name);
    else if (asked.do === "tell") await tellAll(asked.kind, asked.body);
    else
      onWord(
        asked.kind,
        (body) => process.send?.({ heard: body }),
        () => process.send?.({ missed: asked.kind }),
      );
    process.send?.("done");
  });
  await join();
  process.send?.("ready");
}
