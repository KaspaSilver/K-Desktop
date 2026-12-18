// SeedQR, the seed-as-a-QR-code format KasSigner reads and shows (SeedSigner's spec; K 5.6 01fb2214 SeedQR.swift, owner
// 2026-12-15):
//   - Standard: each word's BIP39 index as four digits, 48 digits for 12 words, 96 for 24 (QR numeric mode).
//   - Compact: the seed's entropy as raw bytes, 16 or 32 (QR byte mode).
//   - KasSigner's Plain Text QR: the words, lower case, a space between each.
// K shows the Standard one: KasSigner always loads it, where about one 24-word Compact code in 266,000 has the shape of a
// v1.0.7 frame and never loads. Reading takes all three. The passphrase is never in a SeedQR. Pure: tools/test-seedqr.mjs
// checks it against KasSigner's spec/vectors/v107/seedqr.
import { sha256 } from "@noble/hashes/sha2.js";

function lookupOf(wordList) {
  const map = new Map();
  wordList.forEach((word, i) => map.set(word, i));
  return map;
}

function indicesOf(words, wordList) {
  if (!Array.isArray(words) || (words.length !== 12 && words.length !== 24) || wordList?.length !== 2048) return null;
  const lookup = lookupOf(wordList);
  const out = [];
  for (const word of words) {
    const index = lookup.get(String(word).toLowerCase());
    if (index == null) return null;
    out.push(index);
  }
  return out;
}

/** 12 or 24 indices whose last bits are the BIP39 checksum of the rest. */
function isValid(indices) {
  if (indices.length !== 12 && indices.length !== 24) return false;
  const bits = [];
  for (const index of indices) for (let b = 10; b >= 0; b -= 1) bits.push((index >> b) & 1);
  const entropyBytes = (indices.length / 3) * 4;
  const checksumBits = indices.length / 3;
  const entropy = new Uint8Array(entropyBytes);
  for (let i = 0; i < entropyBytes * 8; i += 1) if (bits[i]) entropy[i >> 3] |= 1 << (7 - (i % 8));
  const expected = sha256(entropy)[0] >> (8 - checksumBits);
  const actual = bits.slice(entropyBytes * 8).reduce((acc, bit) => (acc << 1) | bit, 0);
  return expected === actual;
}

/** The Standard SeedQR's digits, or null when a word isn't on the list, the count isn't 12 or 24, or the checksum fails. */
export function standardSeedQr(words, wordList) {
  const indices = indicesOf(words, wordList);
  if (!indices || !isValid(indices)) return null;
  return indices.map((index) => String(index).padStart(4, "0")).join("");
}

export function wordsFromStandard(text, wordList) {
  const digits = String(text ?? "");
  if ((digits.length !== 48 && digits.length !== 96) || !/^[0-9]+$/.test(digits) || wordList?.length !== 2048) return null;
  const indices = [];
  for (let start = 0; start < digits.length; start += 4) {
    const index = Number(digits.slice(start, start + 4));
    if (index >= 2048) return null;
    indices.push(index);
  }
  return isValid(indices) ? indices.map((index) => wordList[index]) : null;
}

export function wordsFromCompact(bytes, wordList) {
  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  if ((data.length !== 16 && data.length !== 32) || wordList?.length !== 2048) return null;
  // any sixteen letters are some seed's bytes, so plain text is no seed: a real one is all printable once in millions
  // (K audit 2026-12-17 R4)
  if (data.every((byte) => byte >= 0x20 && byte <= 0x7e)) return null;
  const checksumBits = data.length / 4;
  const checksum = sha256(data)[0] >> (8 - checksumBits);
  const bits = [];
  for (const byte of data) for (let b = 7; b >= 0; b -= 1) bits.push((byte >> b) & 1);
  for (let b = checksumBits - 1; b >= 0; b -= 1) bits.push((checksum >> b) & 1);
  const count = Math.floor(bits.length / 11);
  return Array.from({ length: count }, (_, i) => wordList[bits.slice(i * 11, i * 11 + 11).reduce((acc, bit) => (acc << 1) | bit, 0)]);
}

export function wordsFromPlainText(text, wordList) {
  const words = String(text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const indices = indicesOf(words, wordList);
  return indices && isValid(indices) ? words : null;
}

/** The words of whatever seed code was scanned: its text (Standard digits, or Plain Text words) or its raw byte-mode
 *  payload (Compact). Null when it isn't a valid 12 or 24-word seed. */
export function seedQrWords({ text = null, payload = null } = {}, wordList) {
  if (text != null) {
    const trimmed = String(text).trim();
    const words = wordsFromStandard(trimmed, wordList) || wordsFromPlainText(trimmed, wordList);
    if (words) return words;
  }
  if (payload) return wordsFromCompact(payload, wordList);
  return null;
}

/** A scanned code's bytes (jsQR's binaryData) as its words: the bytes read as text first (Standard, Plain Text), then
 *  as a Compact payload. */
export function seedQrWordsFromBytes(bytes, wordList) {
  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  let text = null;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { text = null; }
  return seedQrWords({ text, payload: data }, wordList);
}
