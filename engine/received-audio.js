// Whether a received sound file may go to the browser's player and decoder (K 3404f8b7 ReceivedAudioCheck):
// by its bytes, never by the type its sender names. WebM and Ogg (K's own recordings), M4A, WAV, MP3, AAC and FLAC with a header
// that makes sense; CAF, AU and anything else never.
//
import { parseWebMOpus, opusPacketSamples } from "./webm-opus.js";

// Pure helpers only - no DOM - so tools/test-received-audio.mjs can run them.

/** Lengths that can be shown, in seconds: under a day. */
export const MAX_SHOWN_SECONDS = 86_400;
/** The longest sound decoded for its bars, in seconds; a longer one plays with plain bars. */
export const MAX_DECODED_SECONDS = 600;
const MIN_RATE = 8_000, MAX_RATE = 192_000;

/** A length that can be shown, or null. */
export function shownSeconds(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 && seconds < MAX_SHOWN_SECONDS ? seconds : null;
}

/** What the bytes are ("webm", "ogg", "mp4", "wav", "flac", "mp3"), or null when they aren't to be played. `head`: the file's
 *  first bytes (4 KB are enough); `total`: the whole file's size. */
export function receivedSoundKind(head, total = head?.length ?? 0) {
  if (!head || head.length < 44) return null;
  const text = (at) => String.fromCharCode(head[at], head[at + 1], head[at + 2], head[at + 3]);
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "webm";
  if (text(0) === "OggS") return "ogg";
  // an M4A starts with its first box's size, never another format's name
  if (text(4) === "ftyp") return head[0] === 0 ? "mp4" : null;
  if (text(0) === "RIFF" && text(8) === "WAVE") return isWave(head, total) ? "wav" : null;
  if (text(0) === "fLaC") return isFlac(head) ? "flac" : null;
  if (text(0).startsWith("ID3")) return "mp3";
  // an MPEG audio frame's or an ADTS one's first bits
  return head[0] === 0xff && (head[1] & 0xe0) === 0xe0 ? "mp3" : null;
}

/** How long an Opus recording (WebM or Ogg) really is, in seconds, counted packet by packet and never taken from what the file
 *  says; null when it can't be counted. */
export function opusSeconds(bytes) {
  let packets = null;
  try { packets = bytes[0] === 0x4f ? oggPackets(bytes) : parseWebMOpus(bytes)?.packets; } catch { return null; }
  if (!packets?.length) return null;
  let samples = 0;
  for (const packet of packets) samples += opusPacketSamples(packet);
  return samples / 48_000;
}

/** How long a received sound can be at most, in seconds, counted from its own bytes: what may be decoded for its bars. Null: not
 *  counted here, so it isn't decoded. */
export function countedSeconds(bytes) {
  const kind = receivedSoundKind(bytes.subarray(0, 4_096), bytes.length);
  if (kind === "webm" || kind === "ogg") return opusSeconds(bytes);
  if (kind === "mp4") return mp4Seconds(bytes);
  // plain samples: the bytes are the sound
  if (kind === "wav") return waveSeconds(bytes);
  return null;
}

/** A WAV's, from its size and what its "fmt " says (checked by isWave). */
function waveSeconds(bytes) {
  const number = (at, size) => { let n = 0; for (let i = size - 1; i >= 0; i -= 1) n = n * 256 + bytes[at + i]; return n; };
  for (let at = 12; at + 24 <= Math.min(bytes.length, 4_096);) {
    const size = number(at + 4, 4);
    if (bytes[at] === 0x66 && bytes[at + 1] === 0x6d && bytes[at + 2] === 0x74) return bytes.length / (number(at + 12, 4) * number(at + 20, 2));
    at += 8 + size + (size % 2);
  }
  return null;
}

/** An M4A's, from how many pieces its table lists (up to 2,048 samples each, two channels); null with no table. */
function mp4Seconds(bytes) {
  const number = (at) => bytes[at] * 0x1000000 + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3];
  let pieces = 0, tables = 0;
  for (let at = 0; at + 20 <= bytes.length; at += 1) {
    if (bytes[at] !== 0x73 || bytes[at + 1] !== 0x74 || bytes[at + 2] !== 0x73 || bytes[at + 3] !== 0x7a) continue; // "stsz"
    pieces += number(at + 12);
    tables += 1;
  }
  return tables ? pieces * 1_024 / 44_100 : null;
}

/** The Opus packets of an Ogg file (its first two hold the headers); null when it isn't plain Ogg Opus. */
function oggPackets(bytes) {
  const packets = [];
  let at = 0, startsNew = true, start = null;
  while (at + 27 <= bytes.length) {
    if (String.fromCharCode(...bytes.subarray(at, at + 4)) !== "OggS") return null;
    const segments = bytes[at + 26];
    let body = at + 27 + segments;
    for (let i = 0; i < segments; i += 1) {
      const size = bytes[at + 27 + i];
      if (startsNew) start = body;
      body += size;
      if (body > bytes.length) return null;
      // only its first bytes say how long it is
      startsNew = size < 255;
      if (startsNew) packets.push(bytes.subarray(start, Math.min(start + 2, body)));
    }
    at = body;
  }
  return packets.length > 2 && packets[0][0] === 0x4f && packets[0][1] === 0x70 ? packets.slice(2) : null;
}

/** Its "fmt " says plain samples, one or two channels, at a rate that exists. */
function isWave(head, total) {
  const number = (at, bytes) => { let n = 0; for (let i = bytes - 1; i >= 0; i -= 1) n = n * 256 + head[at + i]; return n; };
  let at = 12;
  while (at + 24 <= head.length) {
    const size = number(at + 4, 4);
    if (String.fromCharCode(...head.slice(at, at + 4)) === "fmt ") {
      const kind = number(at + 8, 2), channels = number(at + 10, 2), rate = number(at + 12, 4), block = number(at + 20, 2), bits = number(at + 22, 2);
      return size >= 16 && [1, 3, 0xfffe].includes(kind) && (channels === 1 || channels === 2) && rate >= MIN_RATE && rate <= MAX_RATE
        && [8, 16, 24, 32, 64].includes(bits) && block === channels * bits / 8;
    }
    if (size > total) return false;
    at += 8 + size + (size % 2);
  }
  return false;
}

/** Its STREAMINFO: the first block, 34 bytes, a rate that exists, one or two channels. */
function isFlac(head) {
  if ((head[4] & 0x7f) !== 0 || head[5] !== 0 || head[6] !== 0 || head[7] !== 34) return false;
  const rate = (head[18] << 12) | (head[19] << 4) | (head[20] >> 4);
  const channels = ((head[20] >> 1) & 0x07) + 1;
  return rate >= MIN_RATE && rate <= MAX_RATE && channels <= 2;
}

/** The kind of the sound in a data: address, read from its first 4 KB; null when it isn't to be played. */
export function soundKindOfDataUrl(src) {
  const url = String(src || "");
  const comma = url.indexOf(",");
  if (!/^data:/i.test(url) || comma < 0 || !/;base64$/i.test(url.slice(0, comma).trim())) return null;
  const body = url.slice(comma + 1, comma + 1 + 5_600).replace(/\s+/g, "");
  let binary;
  try { binary = atob(body.slice(0, body.length - (body.length % 4))); } catch { return null; }
  const head = Uint8Array.from(binary.slice(0, 4_096), (c) => c.charCodeAt(0));
  return receivedSoundKind(head, Math.max(head.length, Math.floor((url.length - comma - 1) * 3 / 4)));
}
