import assert from "node:assert/strict";
import { test } from "node:test";
import { saysItReads } from "#lib/reads.ts";

test("a tool's name says that it reads, and nothing in it that it changes something", () => {
  for (const name of [
    ...[
      "list_issues",
      "listIssues",
      "get-sum",
      "read_file",
      "search",
      "query",
      "GITHUB_GET_A_USER",
    ],
    ...["describe_table", "directory.list"],
  ])
    assert.equal(saysItReads(name), true, name);
  for (const name of [
    ...["create_issue", "echo", "", "get_or_create_tag", "getOrCreateTag", "GMAIL_MARK_AS_READ"],
    // `target` has no "get" in it, and `settings` no "set".
    ...["getPRMerge", "fetchURLDelete", "findAndModify", "fetch_and_forward", "list_and_kill"],
    ...["read_and_archive", "search_and_replace", "read_write_file", "target", "run_query"],
  ])
    assert.equal(saysItReads(name), false, name);
  assert.equal(saysItReads("get_settings"), true);
});
