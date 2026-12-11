// A photo or video sent via Nextcloud goes to a public link without where it was taken (K 1c54aa68, audit 2026-12-10-4
// M5): a JPEG's EXIF/XMP/IPTC segments are cut (when it can't be drawn again), a video's location boxes become `free`,
// and the upload never uses the file's own name.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripJpegMetadata, stripVideoLocation, neutralMediaName, withoutLocation } from "../ui/media-privacy.js";

const seg = (marker, body) => [0xff, marker, ((body.length + 2) >> 8) & 255, (body.length + 2) & 255, ...body];
const exif = [...new TextEncoder().encode("Exif\0\0GPS:37.33,-122.03")];
const jpeg = new Uint8Array([0xff, 0xd8, ...seg(0xe0, [1, 2, 3]), ...seg(0xe1, exif), ...seg(0xfe, [9, 9]), ...seg(0xdb, [4, 5]), 0xff, 0xda, 0, 4, 7, 7, 0xff, 0xd9]);
const clean = stripJpegMetadata(jpeg);
assert.ok(clean.length < jpeg.length);
assert.equal(new TextDecoder().decode(clean).includes("GPS"), false, "no EXIF");
assert.deepEqual([...clean.subarray(0, 2)], [0xff, 0xd8]);
assert.ok(new TextDecoder("latin1").decode(clean).includes("ÿÚ"), "the scan kept");
assert.deepEqual([...clean.subarray(-2)], [0xff, 0xd9]);
// not a JPEG: untouched
const other = new Uint8Array([1, 2, 3]);
assert.equal(stripJpegMetadata(other), other);

// a moov with udta/©xyz, and a meta with keys naming a location and its ilst item
const box = (type, ...children) => {
  const body = children.flatMap((c) => [...c]);
  const size = 8 + body.length;
  return new Uint8Array([(size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, ...[...type].map((ch) => ch.charCodeAt(0)), ...body]);
};
const raw = (...bytes) => new Uint8Array(bytes);
const text = (s) => new Uint8Array([...new TextEncoder().encode(s)]);
const keyEntry = (name) => { const n = text(name); const size = 8 + n.length; return raw((size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, ...text("mdta"), ...n); };
const keys = box("keys", raw(0, 0, 0, 0, 0, 0, 0, 2), keyEntry("com.apple.quicktime.make"), keyEntry("com.apple.quicktime.location.ISO6709"));
const item = (index, value) => { const inner = box("data", raw(0, 0, 0, 1, 0, 0, 0, 0), text(value)); const size = 8 + inner.length; return raw((size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, 0, 0, 0, index, ...inner); };
const ilst = box("ilst", item(1, "Apple"), item(2, "+37.3317-122.0302/"));
const moov = box("moov", box("mvhd", raw(0, 0, 0, 0)), box("udta", box("©xyz", text("+37.33-122.03/"))), box("meta", box("hdlr", raw(0, 0, 0, 0)), keys, ilst));
const before = new TextDecoder("latin1").decode(moov);
assert.ok(stripVideoLocation(moov));
const after = new TextDecoder("latin1").decode(moov);
assert.equal(after.length, before.length, "no byte added or taken");
assert.equal(after.includes("©xyz"), false, "the ©xyz box is free");
const freeCount = (after.match(/free/g) || []).length;
assert.equal(freeCount, 2, "©xyz and the location item");
assert.ok(after.includes("Apple"), "the make kept, as a live item");
assert.equal(new DataView(moov.buffer).getUint32(after.indexOf("Apple") - 24 + 4 - 4 + 4), 1, "the make item keeps its key index");

// names
assert.match(neutralMediaName("photo", "image/jpeg", "IMG_1234 Grandma's house.jpg"), /^photo_\d+\.jpg$/);
assert.match(neutralMediaName("video", "video/quicktime", "trip.MOV"), /^video_\d+\.mov$/);

// a video blob end to end, only its moov changed
const file = new Blob([box("ftyp", text("isom")), box("mdat", raw(1, 2, 3, 4)), (() => { const m = box("moov", box("udta", box("©xyz", text("+1+2/")))); return m; })()], { type: "video/mp4" });
const out = await withoutLocation(file, "video/mp4");
const outText = new TextDecoder("latin1").decode(new Uint8Array(await out.arrayBuffer()));
assert.equal(out.size, file.size);
assert.equal(outText.includes("©xyz"), false);
assert.ok(outText.includes("mdat"));

// the upload strips and renames
const nc = readFileSync(new URL("../ui/nextcloud.js", import.meta.url), "utf8");
assert.match(nc, /blob = await withoutLocation\(blob, type\);/);
assert.match(nc, /filename = neutralMediaName\(/);
console.log("media-privacy: ok");
