// iPhone Photos sorts videos by the capture date written inside the file, so a clip shot last year would land far up the
// library and look as if it was not saved. This gives an mp4/mov the current date without touching picture or sound:
// box sizes stay the same, so nothing in the file moves.

const EPOCH_1904 = 2082844800; // mp4 counts seconds from 1904, not 1970
const CONTAINERS = new Set(["trak", "mdia"]);
const DATED = new Set(["mvhd", "tkhd", "mdhd"]);
const METADATA = new Set(["udta", "meta"]); // text tags: another copy of the date, also GPS and camera

function boxAt(view, at, end) {
  if (at + 8 > end) return null;
  let size = view.getUint32(at);
  let head = 8;
  if (size === 1) {
    if (at + 16 > end) return null;
    size = Number(view.getBigUint64(at + 8));
    head = 16;
  }
  const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => view.getUint8(at + i)));
  return { type, size, head };
}

function patch(view, start, end, seconds) {
  for (let at = start; at < end;) {
    const box = boxAt(view, at, end);
    if (!box || box.size < box.head || at + box.size > end) return;
    const body = at + box.head;
    if (CONTAINERS.has(box.type)) patch(view, body, at + box.size, seconds);
    else if (DATED.has(box.type)) {
      // version (1 byte), flags (3), creation time, modification time
      if (view.getUint8(body) === 1) {
        view.setBigUint64(body + 4, BigInt(seconds));
        view.setBigUint64(body + 12, BigInt(seconds));
      } else {
        view.setUint32(body + 4, seconds);
        view.setUint32(body + 8, seconds);
      }
    } else if (METADATA.has(box.type)) {
      [..."free"].forEach((char, i) => view.setUint8(at + 4 + i, char.charCodeAt(0)));
      new Uint8Array(view.buffer, view.byteOffset + body, box.size - box.head).fill(0);
    }
    at += box.size;
  }
}

// Returns a new blob dated now, or the same one when the file is not a usual mp4/mov.
export async function dateNow(blob) {
  try {
    for (let at = 0; at < blob.size;) {
      const header = new DataView(await blob.slice(at, at + 16).arrayBuffer());
      const box = boxAt(header, 0, header.byteLength);
      if (!box || box.size < box.head || at + box.size > blob.size) return blob;
      if (box.type === "moov") {
        const moov = await blob.slice(at, at + box.size).arrayBuffer();
        patch(new DataView(moov), box.head, box.size, Math.floor(Date.now() / 1000) + EPOCH_1904);
        return new Blob([blob.slice(0, at), moov, blob.slice(at + box.size)], { type: blob.type });
      }
      at += box.size;
    }
  } catch { /* unusual file: keep it as it is */ }
  return blob;
}
