// Turns dropped files (.qp archives, loose .qua + audio, or folders) into
// mapsets, and remembers them in IndexedDB so they survive a page reload.
import { readZip } from './zip.js';
import { parseQua } from './qua.js';

/**
 * @typedef {Object} Mapset
 * @property {string} id
 * @property {string} title
 * @property {string} artist
 * @property {string} creator
 * @property {Array} maps            parsed charts, sorted by difficulty
 * @property {(name: string) => Promise<Blob|null>} getFile
 */

/** Build a mapset from a .qp archive blob. */
export async function mapsetFromQp(blob, id) {
  const entries = readZip(await blob.arrayBuffer());
  const files = new Map();
  for (const [key, e] of entries) {
    files.set(key, { name: e.name, blob: async () => new Blob([await e.read()]) });
  }
  return buildMapset(files, id);
}

/** Build a mapset from loose files ({name, blob}[]). */
export async function mapsetFromFiles(list, id) {
  const files = new Map();
  for (const f of list) files.set(f.name.toLowerCase(), { name: f.name, blob: async () => f.blob });
  return buildMapset(files, id);
}

async function buildMapset(files, id) {
  const maps = [];
  const errors = [];
  for (const [key, f] of files) {
    if (!key.endsWith('.qua')) continue;
    try {
      const text = await (await f.blob()).text();
      const chart = parseQua(text);
      chart.path = f.name;
      chart.dir = dirname(f.name);
      maps.push(chart);
    } catch (err) {
      errors.push(`${f.name}: ${err.message}`);
    }
  }
  if (!maps.length) {
    throw new Error(errors.length ? errors.join('\n') : 'No .qua charts found.');
  }
  maps.sort((a, b) => a.keys - b.keys || a.stats.nps - b.stats.nps);
  const first = maps[0];

  // Look files up relative to the chart's folder, case-insensitively,
  // falling back to a match on the bare file name anywhere in the set.
  const getFile = async (chart, name) => {
    if (!name) return null;
    const norm = name.replace(/\\/g, '/').toLowerCase();
    const candidates = [joinPath(chart.dir, norm), norm];
    for (const c of candidates) if (files.has(c)) return files.get(c).blob();
    const base = norm.split('/').pop();
    for (const [k, f] of files) if (k.split('/').pop() === base) return f.blob();
    return null;
  };

  return {
    id,
    title: first.title,
    artist: first.artist,
    creator: first.creator,
    maps,
    getFile,
    errors,
  };
}

function dirname(p) {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i + 1).toLowerCase();
}
function joinPath(dir, name) {
  return (dir + name).replace(/^\/+/, '');
}

// ---------- Collecting dropped files ----------

/**
 * Flatten a drop (DataTransfer) into [{path, file}] including folder contents.
 * @param {DataTransfer} dt
 */
export async function filesFromDrop(dt) {
  const items = [...(dt.items || [])];
  const entries = items.map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
  if (!entries.length) return [...dt.files].map((file) => ({ path: file.name, file }));
  const out = [];
  await Promise.all(entries.map((e) => walk(e, '', out)));
  return out;
}

async function walk(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    out.push({ path: prefix + entry.name, file });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    let batch;
    const children = [];
    do {
      batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      children.push(...batch);
    } while (batch.length);
    await Promise.all(children.map((c) => walk(c, `${prefix}${entry.name}/`, out)));
  }
}

/**
 * Group dropped files into importable units:
 *  - every .qp (or .zip) archive is its own unit
 *  - loose files are grouped by the folder they came from
 * @returns {Array<{kind: 'qp', name: string, blob: Blob} | {kind: 'files', name: string, files: {name: string, blob: Blob}[]}>}
 */
export function groupDropped(list) {
  const units = [];
  const folders = new Map();
  for (const { path, file } of list) {
    const lower = path.toLowerCase();
    if (lower.endsWith('.qp') || lower.endsWith('.zip')) {
      units.push({ kind: 'qp', name: file.name, blob: file });
      continue;
    }
    const slash = path.lastIndexOf('/');
    const folder = slash < 0 ? '' : path.slice(0, slash);
    const name = slash < 0 ? path : path.slice(slash + 1);
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push({ name, blob: file });
  }
  for (const [folder, files] of folders) {
    if (files.some((f) => f.name.toLowerCase().endsWith('.qua'))) {
      units.push({ kind: 'files', name: folder || files[0].name, files });
    }
  }
  return units;
}

// ---------- Persistence ----------

const DB_NAME = 'webquaver';
const STORE = 'mapsets';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const result = fn(store);
    t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

export async function saveUnit(id, unit) {
  try {
    await tx('readwrite', (s) => s.put({ id, addedAt: Date.now(), ...unit }));
  } catch (err) {
    console.warn('Could not save mapset to browser storage', err);
  }
}

export async function loadUnits() {
  try {
    const all = (await tx('readonly', (s) => s.getAll())) || [];
    return all.sort((a, b) => a.addedAt - b.addedAt);
  } catch (err) {
    console.warn('Could not read saved mapsets', err);
    return [];
  }
}

export async function deleteUnit(id) {
  try {
    await tx('readwrite', (s) => s.delete(id));
  } catch (err) {
    console.warn(err);
  }
}

export async function clearUnits() {
  try {
    await tx('readwrite', (s) => s.clear());
  } catch (err) {
    console.warn(err);
  }
}

/** Turn a stored or freshly-dropped unit into a mapset. */
export function mapsetFromUnit(unit) {
  return unit.kind === 'qp' ? mapsetFromQp(unit.blob, unit.id) : mapsetFromFiles(unit.files, unit.id);
}

/** Stable-ish id for a unit, so dropping the same file twice replaces it. */
export async function unitId(unit) {
  const parts = unit.kind === 'qp'
    ? [unit.name, unit.blob.size]
    : unit.files.map((f) => `${f.name}:${f.blob.size}`).sort();
  const data = new TextEncoder().encode(parts.join('|'));
  const hash = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}
