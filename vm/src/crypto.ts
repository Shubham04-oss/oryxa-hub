// Per-user, per-purpose HKDF-SHA256 + AES-256-GCM envelope encryption for R2 snapshots.
// Uses only Web Crypto APIs so it runs identically in Cloudflare Workers and Node 24.
import { MIN_SECRET_LENGTH } from "./auth.ts";

export const SNAPSHOT_MAGIC = new Uint8Array([0x4f, 0x58, 0x56, 0x31]); // "OXV1"
export type SnapshotPurpose = "workspace" | "browser-profile";

const VALID_PURPOSES = new Set<SnapshotPurpose>(["workspace", "browser-profile"]);
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const encoder = new TextEncoder();

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function assertSnapshotContext(orgId: string, personId: string, purpose: SnapshotPurpose): void {
  if (!ID_PATTERN.test(orgId) || !ID_PATTERN.test(personId)) {
    throw new Error("Invalid orgId or personId for snapshot encryption.");
  }
  if (!VALID_PURPOSES.has(purpose)) {
    throw new Error("Invalid snapshot purpose.");
  }
}

function hkdfInfo(orgId: string, personId: string, purpose: SnapshotPurpose): Uint8Array {
  assertSnapshotContext(orgId, personId, purpose);
  return encoder.encode(`oryxa-vm-r2-snapshot:v1:${orgId}:${personId}:${purpose}`);
}

function snapshotAad(orgId: string, personId: string, purpose: SnapshotPurpose): Uint8Array {
  assertSnapshotContext(orgId, personId, purpose);
  return encoder.encode(`${orgId}:${personId}:${purpose}`);
}

/** Derives a per-user, per-purpose 256-bit AES-GCM key bound to `(orgId, personId, purpose)`. */
export async function deriveUserKey(
  masterSecret: string,
  orgId: string,
  personId: string,
  purpose: SnapshotPurpose,
  usages: ("encrypt" | "decrypt")[] = ["encrypt", "decrypt"],
): Promise<CryptoKey> {
  if (!masterSecret || masterSecret.length < MIN_SECRET_LENGTH) {
    throw new Error("Master secret must be at least 32 characters.");
  }
  const baseKey = await crypto.subtle.importKey(
    "raw",
    toBuffer(encoder.encode(masterSecret)),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const info = hkdfInfo(orgId, personId, purpose);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new ArrayBuffer(0),
      info: toBuffer(info),
    },
    baseKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, usages);
}

/** Encrypts a snapshot archive into `[4B "OXV1"][12B IV][AES-256-GCM ciphertext + tag]`. */
export async function encryptSnapshot(
  plaintext: Uint8Array,
  masterSecret: string,
  orgId: string,
  personId: string,
  purpose: SnapshotPurpose,
): Promise<Uint8Array> {
  const key = await deriveUserKey(masterSecret, orgId, personId, purpose, ["encrypt"]);
  const iv = new Uint8Array(IV_LENGTH);
  crypto.getRandomValues(iv);
  const aad = snapshotAad(orgId, personId, purpose);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBuffer(iv), additionalData: toBuffer(aad) },
      key,
      toBuffer(plaintext),
    ),
  );
  const out = new Uint8Array(SNAPSHOT_MAGIC.byteLength + IV_LENGTH + ciphertext.byteLength);
  out.set(SNAPSHOT_MAGIC, 0);
  out.set(iv, SNAPSHOT_MAGIC.byteLength);
  out.set(ciphertext, SNAPSHOT_MAGIC.byteLength + IV_LENGTH);
  return out;
}

/** Decrypts and authenticates an `"OXV1"` snapshot envelope for `(orgId, personId, purpose)`. */
export async function decryptSnapshot(
  envelope: Uint8Array,
  masterSecret: string,
  orgId: string,
  personId: string,
  purpose: SnapshotPurpose,
): Promise<Uint8Array> {
  const headerLen = SNAPSHOT_MAGIC.byteLength + IV_LENGTH;
  if (envelope.byteLength < headerLen + TAG_LENGTH) {
    throw new Error("Encrypted snapshot is truncated.");
  }
  for (let i = 0; i < SNAPSHOT_MAGIC.byteLength; i++) {
    if (envelope[i] !== SNAPSHOT_MAGIC[i]) {
      throw new Error("Unrecognized snapshot envelope version.");
    }
  }
  const iv = envelope.subarray(SNAPSHOT_MAGIC.byteLength, headerLen);
  const ciphertext = envelope.subarray(headerLen);
  const key = await deriveUserKey(masterSecret, orgId, personId, purpose, ["decrypt"]);
  const aad = snapshotAad(orgId, personId, purpose);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toBuffer(iv), additionalData: toBuffer(aad) },
    key,
    toBuffer(ciphertext),
  );
  return new Uint8Array(plaintext);
}
