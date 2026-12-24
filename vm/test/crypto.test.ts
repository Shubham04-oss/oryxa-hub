// Unit tests for vm/src/crypto.ts: per-user + per-purpose HKDF-SHA256 & AES-256-GCM encryption.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { decryptSnapshot, encryptSnapshot, SNAPSHOT_MAGIC } from "../src/crypto.ts";

const SECRET = "oryxa_vm_crypto_test_secret_at_least_32_characters_long";
const OTHER_SECRET = "oryxa_vm_crypto_other_secret_at_least_32_characters_long";
const ORG_A = "0193c5a2-0000-7000-8000-000000000001";
const ORG_B = "0193c5a2-0000-7000-8000-000000000099";
const ADA = "0193c5a2-0000-7000-8000-000000000002";
const GRACE = "0193c5a2-0000-7000-8000-000000000003";

describe("vm/src/crypto.ts — Purpose-bound Snapshot Encryption", () => {
  test("round-trips both workspace and browser-profile snapshots and refuses purpose swaps", async () => {
    const workspaceBytes = new TextEncoder().encode("workspace-tar-zst-contents");
    const profileBytes = new TextEncoder().encode("browser-profile-cookies-and-storage");

    const encWorkspace = await encryptSnapshot(workspaceBytes, SECRET, ORG_A, ADA, "workspace");
    const encProfile = await encryptSnapshot(profileBytes, SECRET, ORG_A, ADA, "browser-profile");

    assert.deepEqual(encWorkspace.subarray(0, 4), SNAPSHOT_MAGIC);
    assert.deepEqual(encProfile.subarray(0, 4), SNAPSHOT_MAGIC);
    assert.equal(Buffer.from(encWorkspace).includes("workspace-tar"), false);
    assert.equal(Buffer.from(encProfile).includes("browser-profile-cookies"), false);

    assert.deepEqual(
      await decryptSnapshot(encWorkspace, SECRET, ORG_A, ADA, "workspace"),
      workspaceBytes,
    );
    assert.deepEqual(
      await decryptSnapshot(encProfile, SECRET, ORG_A, ADA, "browser-profile"),
      profileBytes,
    );

    // Cross-purpose blob substitution MUST fail authentication!
    await assert.rejects(decryptSnapshot(encWorkspace, SECRET, ORG_A, ADA, "browser-profile"));
    await assert.rejects(decryptSnapshot(encProfile, SECRET, ORG_A, ADA, "workspace"));

    // Cross-tenant and cross-person substitution MUST fail authentication!
    await assert.rejects(decryptSnapshot(encWorkspace, SECRET, ORG_A, GRACE, "workspace"));
    await assert.rejects(decryptSnapshot(encWorkspace, SECRET, ORG_B, ADA, "workspace"));
    await assert.rejects(decryptSnapshot(encWorkspace, OTHER_SECRET, ORG_A, ADA, "workspace"));

    // Tampered ciphertext MUST fail authentication!
    const tampered = new Uint8Array(encWorkspace);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] as number) ^ 0xff;
    await assert.rejects(decryptSnapshot(tampered, SECRET, ORG_A, ADA, "workspace"));
  });
});
