// Minimal ZIP reader for .qp mapset archives.
// Supports "stored" and "deflate" entries using the browser's built-in
// DecompressionStream, so no third-party zip library is needed.

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/**
 * Read the entries of a zip archive.
 * @param {ArrayBuffer} buffer
 * @returns {Map<string, {name: string, read: () => Promise<Uint8Array>}>} keyed by lower-case path
 */
export function readZip(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // The End Of Central Directory record sits in the last 22..65557 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip archive (no end of central directory found).');

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries = new Map();
  const utf8 = new TextDecoder('utf-8');

  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== CEN_SIG) throw new Error('Corrupt zip central directory.');
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // directory

    const read = async () => {
      if (view.getUint32(localOffset, true) !== LOC_SIG) throw new Error(`Corrupt zip entry: ${name}`);
      const lNameLen = view.getUint16(localOffset + 26, true);
      const lExtraLen = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const data = bytes.subarray(start, start + compSize);
      if (method === 0) return data.slice();
      if (method === 8) return inflateRaw(data, size);
      throw new Error(`Unsupported zip compression method ${method} for ${name}`);
    };
    entries.set(name.toLowerCase(), { name, read });
  }
  return entries;
}

async function inflateRaw(data, expectedSize) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (expectedSize && out.length !== expectedSize) {
    console.warn(`zip: inflated size ${out.length} != expected ${expectedSize}`);
  }
  return out;
}
