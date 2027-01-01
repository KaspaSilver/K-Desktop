// Encrypted Backup Envelope — the cross-platform at-rest encryption for
// exported chat archives (version 2) and the Nextcloud contacts file
// (`kachat-contacts.json`, version 1, NEXTCLOUD_SYNC.md).
// See MESSAGING.md "Encrypted Backup Envelope" in the iOS repo.
//
// Envelope (the file's ENTIRE content):
//   { "kachatEncryptedBackup": 1 or 2,
//     "cipher": "aes-256-gcm",
//     "nonce": "<base64, 12 random bytes, fresh per write>",
//     "ciphertext": "<base64, AES-256-GCM ciphertext with the 16-byte tag appended>",
//     "walletHint": "<first 8 bytes of SHA-256(walletAddress), hex>" }
//
// Version 2, quantum-safe (owner, 2027-01-01): what an exported chat archive is written with. Its key
// comes from the account's words (QuantumSafeKeys.archiveKey, engine/quantum-safe.js), so a quantum
// computer can't work it out from the address. It's never version 1 because the words couldn't be
// read: the export is refused instead. Each version opens with its own key only.
//
// Version 1's key derivation (identical on every platform):
//   key = SHA-256( identity_private_key_bytes || UTF8("kachat-backup-v1") )
// where identity_private_key_bytes is the raw 32-byte private key of the
// chatting/identity address (m/44'/111111'/0'/0/0). Any device holding the
// seed derives the same key; nothing else can read the archive.
//
// Readers: legacy plaintext archives stay restorable indefinitely (a file whose
// top level lacks kachatEncryptedBackup 1 or 2 passes through unchanged).
// Writers ALWAYS encrypt. A failed decrypt throws so callers abort before any
// upload — the existing remote file is never overwritten.

const BACKUP_KEY_SUFFIX = "kachat-backup-v1";
const BACKUP_NONCE_BYTES = 12;

export const BACKUP_DECRYPT_FAILED_MESSAGE =
  "Could not decrypt the backup. It may belong to a different account.";

function hexToBytes(hex) {
  const clean = String(hex || "").trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error("Backup key material is not valid hex.");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Chunked btoa/atob — an archive with photos or group history can be megabytes,
// and String.fromCharCode(...bytes) would blow the call stack on one that size.
function bytesToBase64(bytes) {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(String(base64 || ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** First 8 bytes of SHA-256(walletAddress), hex — lets a device skip a foreign
 *  wallet's file without decrypting it. */
export async function backupWalletHint(walletAddress) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(walletAddress || "")));
  return bytesToHex(new Uint8Array(digest).slice(0, 8));
}

async function deriveBackupKey(identityPrivateKeyHex) {
  const keyBytes = hexToBytes(identityPrivateKeyHex);
  if (keyBytes.length !== 32) {
    throw new Error("Backup encryption needs the 32-byte identity private key.");
  }
  const suffix = new TextEncoder().encode(BACKUP_KEY_SUFFIX);
  const material = new Uint8Array(keyBytes.length + suffix.length);
  material.set(keyBytes, 0);
  material.set(suffix, keyBytes.length);
  const digest = await crypto.subtle.digest("SHA-256", material);
  material.fill(0);
  keyBytes.fill(0);
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export const BACKUP_KEY_UNAVAILABLE_MESSAGE =
  "The wallet key needed to encrypt the backup is not available.";

/** Version 2's key: 32 bytes from the account's words. */
async function importArchiveKey(archiveKey) {
  if (!(archiveKey instanceof Uint8Array) || archiveKey.length !== 32) {
    throw Object.assign(new Error(BACKUP_KEY_UNAVAILABLE_MESSAGE), { code: "keyUnavailable" });
  }
  return crypto.subtle.importKey("raw", archiveKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** Parses `json` and returns the envelope object when it IS one (top level has
 *  kachatEncryptedBackup 1 or 2), else null (legacy plaintext or unreadable —
 *  those flow to the existing plaintext validators unchanged). */
export function parseBackupEnvelope(json) {
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === "object" && [1, 2].includes(Number(parsed.kachatEncryptedBackup))) return parsed;
  } catch { /* not JSON — let the legacy path report it */ }
  return null;
}

export const BACKUP_NOT_ENCRYPTED_MESSAGE =
  "This file isn't an encrypted KaChat archive, so it can't be imported.";

/**
 * A chat archive imported from a file: only an encrypted export, which is all KaChat writes (iOS
 * d23e6f7a BackupEnvelope.notEncrypted). Nothing in a plaintext archive is checked against the
 * chain or a key, so its messages, contacts and groups would be taken as they are from whoever
 * sent the file. Throws BACKUP_NOT_ENCRYPTED_MESSAGE for anything else, before reading it, and
 * BACKUP_DECRYPT_FAILED_MESSAGE as openBackupEnvelope does.
 */
export async function openEncryptedArchive(json, identityPrivateKeyHex, walletAddress, archiveKey = null) {
  if (!parseBackupEnvelope(json)) throw new Error(BACKUP_NOT_ENCRYPTED_MESSAGE);
  return openBackupEnvelope(json, identityPrivateKeyHex, walletAddress, archiveKey);
}

/** An exported chat archive: version 2, sealed with `archiveKey` (from the account's words). Without it the export is
 *  refused, never written with version 1's key. */
export async function sealEncryptedArchive(plaintextJson, archiveKey, walletAddress) {
  return sealWith(await importArchiveKey(archiveKey), 2, plaintextJson, walletAddress);
}

/** Encrypts a plaintext archive JSON string into the envelope (a JSON string,
 *  the file's entire content). Fresh random nonce per write. */
export async function sealBackupEnvelope(plaintextJson, identityPrivateKeyHex, walletAddress) {
  return sealWith(await deriveBackupKey(identityPrivateKeyHex), 1, plaintextJson, walletAddress);
}

async function sealWith(key, version, plaintextJson, walletAddress) {
  const nonce = crypto.getRandomValues(new Uint8Array(BACKUP_NONCE_BYTES));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    key,
    new TextEncoder().encode(String(plaintextJson)),
  ));
  return JSON.stringify({
    kachatEncryptedBackup: version,
    cipher: "aes-256-gcm",
    nonce: bytesToBase64(nonce),
    ciphertext: bytesToBase64(ciphertext),
    walletHint: await backupWalletHint(walletAddress),
  });
}

/**
 * The reader: envelope in, plaintext archive JSON out. Legacy plaintext passes
 * through unchanged. Throws BACKUP_DECRYPT_FAILED_MESSAGE on a walletHint
 * mismatch (foreign wallet, skipped without decrypting) or any decrypt failure
 * (wrong key, corrupt file) — callers abort before uploading anything.
 */
export async function openBackupEnvelope(json, identityPrivateKeyHex, walletAddress, archiveKey = null) {
  const envelope = parseBackupEnvelope(json);
  if (!envelope) return json;
  // The error says whose file it is (NEXTCLOUD_SYNC.md §7), so the sync can decide: another
  // wallet's file is never touched ("foreignWallet"), this wallet's unreadable one is replaced in
  // place ("ownUnreadable"), and a hint-less envelope can't be attributed ("unattributed").
  let ownHint = false;
  if (envelope.walletHint && walletAddress) {
    const expected = await backupWalletHint(walletAddress);
    if (String(envelope.walletHint).toLowerCase() !== expected) {
      const foreign = new Error(BACKUP_DECRYPT_FAILED_MESSAGE);
      foreign.code = "foreignWallet";
      throw foreign;
    }
    ownHint = true;
  }
  // version 2's own key; without the words it says so, rather than that the file is another account's
  const quantumSafeKey = Number(envelope.kachatEncryptedBackup) === 2 ? await importArchiveKey(archiveKey) : null;
  try {
    const key = quantumSafeKey || await deriveBackupKey(identityPrivateKeyHex);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.nonce) },
      key,
      base64ToBytes(envelope.ciphertext),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    const failed = new Error(BACKUP_DECRYPT_FAILED_MESSAGE);
    failed.code = ownHint ? "ownUnreadable" : "unattributed";
    throw failed;
  }
}
