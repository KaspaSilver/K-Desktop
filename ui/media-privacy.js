// What a photo or video carries besides its picture never goes to a public link (K 1c54aa68, audit 2026-12-10-4 M5):
// a Nextcloud upload is shared by URL, and a phone's photo holds where it was taken. Photos are drawn again (the
// orientation applied, then no EXIF, GPS or XMP); a JPEG that can't be drawn has its metadata segments cut instead.
// Videos keep every byte but their location: in the `moov` box, `©xyz` and `loci` and any metadata item keyed as a
// location are renamed `free`, which every player skips. Only the `moov` box is read, never the whole video.

const VIDEO_TYPES = /^(video\/(mp4|quicktime|x-m4v|3gpp|3gpp2))$/i;
const DRAWABLE = /^image\/(jpeg|png|webp)$/i;

/** The blob without location metadata, or the blob itself when there is nothing to strip (a GIF, audio) or it
 *  can't be read. Never throws. */
export async function withoutLocation(blob, contentType = blob?.type || "") {
  const type = String(contentType || "").toLowerCase();
  try {
    if (DRAWABLE.test(type)) return (await redrawn(blob, type)) || (type === "image/jpeg" ? await jpegWithoutMetadata(blob) : blob);
    if (VIDEO_TYPES.test(type)) return await videoWithoutLocation(blob);
  } catch { /* the cut below, or the original */ }
  try { if (type === "image/jpeg") return await jpegWithoutMetadata(blob); } catch { /* as is */ }
  return blob;
}

/** A neutral name for an upload ("photo_<time>.jpg"): never the file's own name, which can name a person or place. */
export function neutralMediaName(kind, contentType = "", fallbackName = "") {
  const fromType = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic",
    "video/mp4": "mp4", "video/quicktime": "mov", "video/x-m4v": "m4v", "video/webm": "webm",
  }[String(contentType || "").toLowerCase()];
  const fromName = (String(fallbackName || "").match(/\.([a-z0-9]{1,5})$/i) || [])[1];
  const ext = (fromType || fromName || "bin").toLowerCase();
  return `${kind}_${Date.now()}.${ext}`;
}

async function redrawn(blob, type) {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const out = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.95));
    return out && out.size > 0 ? out : null;
  } finally {
    bitmap.close?.();
  }
}

/** A JPEG with its APP1 (EXIF, XMP), APP13 (IPTC) and comment segments cut; the picture's own segments kept. */
export async function jpegWithoutMetadata(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return new Blob([stripJpegMetadata(bytes)], { type: "image/jpeg" });
}
export function stripJpegMetadata(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const keep = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return bytes; // not a marker where one should be: leave the file alone
    const marker = bytes[at + 1];
    // start of scan: the rest is the picture
    if (marker === 0xda) { keep.push(bytes.subarray(at)); break; }
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2 || at + 2 + length > bytes.length) return bytes;
    const segment = bytes.subarray(at, at + 2 + length);
    const dropped = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (!dropped) keep.push(segment);
    at += 2 + length;
  }
  const total = keep.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of keep) { out.set(part, offset); offset += part.length; }
  return out;
}

// --- Videos (ISO BMFF / QuickTime) ---------------------------------------------------------------------------------

const CONTAINERS = new Set(["moov", "trak", "udta", "meta", "mdia", "minf", "ilst"]);
const LOCATION_BOXES = new Set(["©xyz", "loci"]);

async function videoWithoutLocation(blob) {
  // the top-level boxes, read header by header: find moov
  let at = 0;
  while (at + 8 <= blob.size) {
    const head = new DataView(await blob.slice(at, at + 16).arrayBuffer());
    let size = head.getUint32(0);
    const type = String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7));
    let headerSize = 8;
    if (size === 1) { size = Number(head.getBigUint64(8)); headerSize = 16; }
    else if (size === 0) size = blob.size - at;
    if (size < headerSize || at + size > blob.size) return blob;
    if (type === "moov") {
      // a header bigger than 64 MB isn't a phone's video: left alone
      if (size > 64 * 1024 * 1024) return blob;
      const moov = new Uint8Array(await blob.slice(at, at + size).arrayBuffer());
      if (!stripVideoLocation(moov, headerSize)) return blob;
      return new Blob([blob.slice(0, at), moov, blob.slice(at + size)], { type: blob.type });
    }
    at += size;
  }
  return blob;
}

/** Renames every location box inside `moov` (bytes, its header `headerSize` long) to `free`, in place. True when one
 *  was found. */
export function stripVideoLocation(moov, headerSize = 8) {
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  let changed = false;
  const typeAt = (at) => String.fromCharCode(moov[at + 4], moov[at + 5], moov[at + 6], moov[at + 7]);
  const free = (at) => { moov[at + 4] = 0x66; moov[at + 5] = 0x72; moov[at + 6] = 0x65; moov[at + 7] = 0x65; changed = true; };
  const walk = (start, end, parent, locationKeys) => {
    let at = start;
    while (at + 8 <= end) {
      let size = view.getUint32(at);
      let head = 8;
      if (size === 1) { size = Number(view.getBigUint64(at + 8)); head = 16; }
      else if (size === 0) size = end - at;
      if (size < head || at + size > end) return;
      const type = typeAt(at);
      if (LOCATION_BOXES.has(type)) {
        free(at);
      } else if (parent === "ilst" && locationKeys.has(view.getUint32(at + 4))) {
        // an mdta item keyed (by its 1-based index in `keys`) as a location
        free(at);
      } else if (type === "meta") {
        // QuickTime `meta` has no version/flags; ISO `meta` does (its first child then isn't at +8)
        const inner = at + head;
        const isoMeta = inner + 8 <= at + size && view.getUint32(inner) === 0;
        const childStart = isoMeta ? inner + 4 : inner;
        walk(childStart, at + size, "meta", readLocationKeys(childStart, at + size));
      } else if (CONTAINERS.has(type)) {
        walk(at + head, at + size, type, locationKeys);
      }
      at += size;
    }
  };
  // the mdta `keys` box's entries naming a location: their indices, 1-based
  const readLocationKeys = (start, end) => {
    const found = new Set();
    let at = start;
    while (at + 8 <= end) {
      const size = view.getUint32(at);
      if (size < 8 || at + size > end) break;
      if (typeAt(at) === "keys" && size >= 16) {
        const count = view.getUint32(at + 12);
        let entry = at + 16;
        for (let index = 1; index <= count && entry + 8 <= at + size; index += 1) {
          const entrySize = view.getUint32(entry);
          if (entrySize < 8 || entry + entrySize > at + size) break;
          const name = String.fromCharCode(...moov.subarray(entry + 8, entry + entrySize));
          if (/location/i.test(name)) found.add(index);
          entry += entrySize;
        }
      }
      at += size;
    }
    return found;
  };
  walk(headerSize, moov.length, "moov", new Set());
  return changed;
}
