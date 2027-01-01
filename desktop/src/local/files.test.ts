import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempFolder } from "../test-kit.ts";
import { CHAT_FILES, isIt, keep } from "./files.ts";

const sent = (name: string, text: string) => {
  const data = Buffer.from(text);
  const id = createHash("sha256").update(data).digest("hex").slice(0, 16);
  return { file: { id, name, type: "text/csv" }, data };
};
const workspace = () => join(tempFolder("oryxa-files"), "Workspace");

test("a file goes into its chat's folder once, under its own name or the next free one", () => {
  const folder = workspace();
  const [first, second] = [sent("list.csv", "a,b"), sent("list.csv", "c,d")];
  assert.equal(keep(folder, "ses_a", first.file), undefined, "not there yet");
  const at = (name: string) => join(CHAT_FILES, "ses_a", name);
  assert.equal(keep(folder, "ses_a", first.file, first.data)?.place, at("list.csv"));
  assert.equal(keep(folder, "ses_a", second.file, second.data)?.place, at("list 2.csv"));
  // Both are found again, and not put there twice.
  for (const { file, data } of [second, first, second])
    assert.deepEqual(keep(folder, "ses_a", file, data)?.data, data);
  assert.deepEqual(readdirSync(join(folder, CHAT_FILES, "ses_a")).sort(), [
    "list 2.csv",
    "list.csv",
  ]);
  // What the agent has made of one stays, and the one they sent is put beside it.
  writeFileSync(join(folder, at("list.csv")), "a,b,c");
  assert.equal(keep(folder, "ses_a", first.file), undefined);
  assert.equal(keep(folder, "ses_a", first.file, first.data)?.place, at("list 3.csv"));
  assert.equal(readFileSync(join(folder, at("list.csv")), "utf8"), "a,b,c");
  assert.equal(
    keep(folder, "ses_b", first.file, first.data)?.place,
    join(CHAT_FILES, "ses_b", "list.csv"),
  );
});

test("no name leads out of the chat's folder, or is of a hidden file", () => {
  const folder = workspace();
  const names = ["../../../.zshrc", "..", ".env", "a\\b:\n\u202ec.txt", "", "/etc/hosts"];
  const kept = names.map((name) => {
    const { file, data } = sent(name, name || "none");
    return keep(folder, "../ses a", file, data)?.place;
  });
  assert.deepEqual(
    kept.map((place) => place?.slice(CHAT_FILES.length)),
    ["zshrc", "file", "env", "abc.txt", "file 2", "hosts"].map((name) => `/___ses_a/${name}`),
  );
  assert.deepEqual(readdirSync(folder), [CHAT_FILES]);
});

test("a link that the agent made is never followed", () => {
  const away = tempFolder("oryxa-away");
  const { file, data } = sent("list.csv", "a,b");
  const whole = workspace();
  mkdirSync(whole);
  symlinkSync(away, join(whole, CHAT_FILES));
  assert.throws(() => keep(whole, "ses_a", file, data));
  const one = workspace();
  mkdirSync(join(one, CHAT_FILES), { recursive: true });
  symlinkSync(away, join(one, CHAT_FILES, "ses_a"));
  assert.throws(() => keep(one, "ses_a", file, data));
  // In the place of a file, it is passed by, also one to a file that is the very same.
  writeFileSync(join(away, "same"), data);
  const inside = workspace();
  mkdirSync(join(inside, CHAT_FILES, "ses_a"), { recursive: true });
  symlinkSync(join(away, "same"), join(inside, CHAT_FILES, "ses_a", "list.csv"));
  symlinkSync(join(away, "none"), join(inside, CHAT_FILES, "ses_a", "list 2.csv"));
  const kept = keep(inside, "ses_a", file, data);
  assert.equal(kept?.place, join(CHAT_FILES, "ses_a", "list 3.csv"));
  assert.equal(existsSync(join(away, "none")), false);
  assert.deepEqual(readdirSync(away), ["same"]);
});

test("a folder that becomes a link just after the look at it leads nowhere", {
  skip: process.platform !== "darwin" && "only macOS can refuse one on the way",
}, () => {
  const away = tempFolder("oryxa-away");
  const { file, data } = sent("list.csv", "a,b");
  const folder = workspace();
  const chat = join(folder, CHAT_FILES, "ses_a");
  // The name is looked at once its folder has been, so this is the agent in between.
  const named = new Proxy(file, {
    get(it, key) {
      if (key === "name") {
        rmSync(chat, { recursive: true });
        symlinkSync(away, chat);
      }
      return Reflect.get(it, key);
    },
  });
  assert.throws(() => keep(folder, "ses_a", named, data), { code: "ELOOP" });
  assert.deepEqual(readdirSync(away), []);
});

test("only the very file that the hub means is taken, and none over 8 MB", () => {
  const { file, data } = sent("list.csv", "a,b");
  assert.equal(isIt(data, file), true);
  assert.equal(isIt(Buffer.from("a,"), file), false);
  const large = sent("large.csv", "a".repeat(8 * 1024 * 1024 + 1));
  assert.equal(isIt(large.data, large.file), false);
});
