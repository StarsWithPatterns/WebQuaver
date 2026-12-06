import {
  filesFromDrop, groupDropped, mapsetFromUnit, saveUnit, loadUnits, deleteUnit, clearUnits, unitId,
} from './library.js';
import { Game, JUDGEMENTS } from './game.js';

const $ = (s) => document.querySelector(s);

// ---------- settings ----------

const DEFAULT_KEYS = {
  1: ['Space'],
  2: ['KeyF', 'KeyJ'],
  3: ['KeyF', 'Space', 'KeyJ'],
  4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
  5: ['KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK'],
  6: ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
  7: ['KeyS', 'KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK', 'KeyL'],
  8: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon'],
  9: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon'],
  10: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyV', 'KeyN', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon'],
};
const DEFAULTS = {
  speed: 22, offset: 0, rate: 1, volume: 0.8, dim: 0.75, laneWidth: 84,
  downscroll: true, ignoreSv: false, autoplay: false, keys: DEFAULT_KEYS,
};
const settings = loadSettings();

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('wq.settings') || '{}');
    return { ...DEFAULTS, ...s, keys: { ...DEFAULT_KEYS, ...(s.keys || {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}
function saveSettings() {
  localStorage.setItem('wq.settings', JSON.stringify(settings));
}

const bests = JSON.parse(localStorage.getItem('wq.bests') || '{}');
const bestKey = (set, chart) => `${chart.mapId ?? `${set.id}:${chart.path}`}`;

// ---------- library state ----------

/** @type {Array<any>} */
let mapsets = [];
let selectedSet = null;
let selectedMap = null;
const thumbs = new Map(); // mapset id -> object URL

async function addUnits(units, { persist }) {
  const added = [];
  const errors = [];
  for (const unit of units) {
    try {
      unit.id = unit.id || await unitId(unit);
      const set = await mapsetFromUnit(unit);
      mapsets = mapsets.filter((m) => m.id !== set.id);
      mapsets.push(set);
      added.push(set);
      if (persist) await saveUnit(unit.id, { kind: unit.kind, name: unit.name, blob: unit.blob, files: unit.files });
      loadThumb(set);
    } catch (err) {
      console.error(err);
      errors.push(`${unit.name}: ${err.message}`);
    }
  }
  mapsets.sort((a, b) => a.title.localeCompare(b.title));
  return { added, errors };
}

async function loadThumb(set) {
  if (thumbs.has(set.id)) return;
  const chart = set.maps.find((m) => m.backgroundFile) || set.maps[0];
  const blob = await set.getFile(chart, chart.backgroundFile).catch(() => null);
  if (!blob) return;
  thumbs.set(set.id, URL.createObjectURL(blob));
  renderList();
  if (selectedSet?.id === set.id) renderDetail();
}

async function handleFiles(list) {
  if (!list.length) return;
  const units = groupDropped(list);
  if (!units.length) {
    toast('No Quaver songs found. Drop .qp files, or a folder with .qua charts and audio.');
    return;
  }
  toast(`Importing ${units.length} song${units.length > 1 ? 's' : ''}…`, 60000);
  const { added, errors } = await addUnits(units, { persist: true });
  let msg = added.length ? `Added ${added.length} song${added.length > 1 ? 's' : ''}.` : '';
  if (errors.length) msg += `${msg ? '\n' : ''}Couldn't read:\n${errors.join('\n')}`;
  toast(msg || 'Nothing imported.', errors.length ? 8000 : 2500);
  if (added.length) select(added[0]);
  showLibrary();
}

// ---------- drag & drop ----------

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types?.includes('Files') || !$('#game').hidden) return;
  dragDepth++;
  $('#drop-overlay').hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('#drop-overlay').hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#drop-overlay').hidden = true;
  if (!$('#game').hidden) return;
  handleFiles(await filesFromDrop(e.dataTransfer));
});

$('#file-input').addEventListener('change', (e) => {
  handleFiles([...e.target.files].map((file) => ({ path: file.name, file })));
  e.target.value = '';
});
$('#folder-input').addEventListener('change', (e) => {
  handleFiles([...e.target.files].map((file) => ({ path: file.webkitRelativePath || file.name, file })));
  e.target.value = '';
});

// ---------- song select rendering ----------

function showLibrary() {
  for (const s of ['#game', '#results']) $(s).hidden = true;
  $('#library').hidden = false;
  const has = mapsets.length > 0;
  $('#empty').hidden = has;
  $('#browser').hidden = !has;
  renderList();
  renderDetail();
}

function select(set, map) {
  selectedSet = set;
  selectedMap = map || set.maps[0];
  renderList();
  renderDetail();
}

$('#search').addEventListener('input', renderList);

function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  const ul = $('#song-list');
  ul.innerHTML = '';
  for (const set of mapsets) {
    const hay = `${set.title} ${set.artist} ${set.creator} ${set.maps.map((m) => m.difficulty).join(' ')}`.toLowerCase();
    if (q && !hay.includes(q)) continue;
    const li = document.createElement('li');
    if (set === selectedSet) li.className = 'active';
    const thumb = el('div', 'thumb');
    if (thumbs.has(set.id)) thumb.style.backgroundImage = `url("${thumbs.get(set.id)}")`;
    const meta = el('div', 'meta');
    meta.append(el('div', 't', set.title), el('div', 'a', `${set.artist} · ${set.maps.length} diff${set.maps.length > 1 ? 's' : ''}`));
    li.append(thumb, meta);
    li.addEventListener('click', () => select(set));
    ul.append(li);
  }
}

function renderDetail() {
  const d = $('#detail');
  d.innerHTML = '';
  const set = selectedSet;
  if (!set) {
    d.append(el('div', 'hero', ''));
    d.firstChild.append(el('h2', '', 'Pick a song'), el('div', 'artist', 'Choose something from the list on the left.'));
    return;
  }
  const hero = el('div', 'hero');
  if (thumbs.has(set.id)) hero.style.backgroundImage = `url("${thumbs.get(set.id)}")`;
  hero.append(el('h2', '', set.title), el('div', 'artist', set.artist));
  if (set.creator) hero.append(el('div', 'by', `Mapped by ${set.creator}`));
  d.append(hero);

  const diffs = el('div', 'diffs');
  for (const m of set.maps) {
    const b = el('button', `diff${m === selectedMap ? ' active' : ''}`);
    const mode = el('span', `mode k${m.keys}`, `${m.keys}K`);
    const mid = el('div');
    const len = fmtTime(m.stats.lengthMs);
    mid.append(
      el('div', 'name', m.difficulty || 'Untitled difficulty'),
      el('div', 'stats', `${m.stats.notes} notes · ${m.stats.longNotes} holds · ${len} · ${m.stats.nps.toFixed(1)} notes/s`),
    );
    const best = bests[bestKey(set, m)];
    const bestEl = el('div', 'best', best ? `${best.grade} · ${best.accuracy.toFixed(2)}%` : '');
    b.append(mode, mid, bestEl);
    b.addEventListener('click', () => { selectedMap = m; renderDetail(); });
    b.addEventListener('dblclick', () => { selectedMap = m; play(); });
    diffs.append(b);
  }
  d.append(diffs);

  if (set.errors?.length) d.append(el('div', 'warn', `Some charts couldn't be read:\n${set.errors.join('\n')}`));

  const row = el('div', 'play-row');
  const playBtn = el('button', 'btn', 'Play');
  playBtn.addEventListener('click', play);
  const keys = (settings.keys[selectedMap.keys] || []).map(keyLabel).join(' ');
  const removeBtn = el('button', 'btn ghost small', 'Remove song');
  removeBtn.addEventListener('click', async () => {
    await deleteUnit(set.id);
    mapsets = mapsets.filter((m) => m !== set);
    selectedSet = mapsets[0] || null;
    selectedMap = selectedSet?.maps[0] || null;
    showLibrary();
  });
  row.append(playBtn, el('span', 'keys-hint', `Keys: ${keys}  ·  Enter to play  ·  Esc to pause`), removeBtn);
  d.append(row);
}

// Keyboard on song select: arrows change difficulty, Enter plays.
window.addEventListener('keydown', (e) => {
  if ($('#library').hidden || !$('#settings').hidden || !selectedSet) return;
  if (document.activeElement === $('#search') && !['Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const maps = selectedSet.maps;
  const i = maps.indexOf(selectedMap);
  if (e.key === 'Enter') { e.preventDefault(); play(); }
  if (e.key === 'ArrowDown' && i < maps.length - 1) { e.preventDefault(); selectedMap = maps[i + 1]; renderDetail(); }
  if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); selectedMap = maps[i - 1]; renderDetail(); }
});

// ---------- gameplay ----------

let game = null;
let lastPlay = null;
const audioCache = new Map(); // `${setId}:${audioFile}` -> AudioBuffer

async function play() {
  if (!selectedSet || !selectedMap) return;
  lastPlay = { set: selectedSet, map: selectedMap };
  const { set, map } = lastPlay;
  $('#library').hidden = true;
  $('#results').hidden = true;
  $('#game').hidden = false;
  $('#loading').hidden = false;
  $('#pause').hidden = true;

  try {
    const keyCodes = settings.keys[map.keys] || DEFAULT_KEYS[map.keys];
    if (!keyCodes || keyCodes.length < map.keys) throw new Error(`No key bindings for ${map.keys}K. Set them in Settings.`);

    const cacheKey = `${set.id}:${map.audioFile}`;
    let buffer = audioCache.get(cacheKey);
    if (!buffer) {
      const blob = await set.getFile(map, map.audioFile);
      if (!blob) throw new Error(`Audio file "${map.audioFile}" isn't in this mapset.`);
      const tmp = new (window.AudioContext || window.webkitAudioContext)();
      try {
        buffer = await tmp.decodeAudioData(await blob.arrayBuffer());
      } catch {
        throw new Error(`This browser can't play the audio file "${map.audioFile}".`);
      } finally {
        tmp.close();
      }
      audioCache.clear(); // keep memory use down: one song at a time
      audioCache.set(cacheKey, buffer);
    }

    let bg = null;
    const bgBlob = await set.getFile(map, map.backgroundFile).catch(() => null);
    if (bgBlob) bg = await loadImage(bgBlob).catch(() => null);

    $('#loading').hidden = true;
    game?.destroy();
    game = new Game($('#canvas'), map, buffer, bg, { ...settings, keys: keyCodes }, {
      onEnd: (r) => showResults(set, map, r),
      onPause: () => { $('#pause').hidden = false; },
      onResume: () => { $('#pause').hidden = true; },
    });
    await game.start();
    window.wqGame = game; // handy for debugging from the console
  } catch (err) {
    console.error(err);
    $('#loading').hidden = true;
    game?.destroy();
    game = null;
    toast(err.message, 6000);
    showLibrary();
  }
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = URL.createObjectURL(blob);
  });
}

$('#pause').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  $('#pause').hidden = true;
  if (act === 'resume') await game?.resume();
  if (act === 'restart') play();
  if (act === 'quit') { game?.destroy(); game = null; showLibrary(); }
});
// Pause automatically when the tab loses focus.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && game && game.running && !game.paused) game.pause();
});

function showResults(set, map, r) {
  game?.destroy();
  game = null;
  $('#game').hidden = true;
  $('#results').hidden = false;

  const key = bestKey(set, map);
  const prev = bests[key];
  const isBest = !r.autoplay && (!prev || r.score > prev.score);
  if (isBest) {
    bests[key] = { score: r.score, accuracy: r.accuracy, grade: r.grade, combo: r.maxCombo, at: Date.now() };
    localStorage.setItem('wq.bests', JSON.stringify(bests));
  }

  const head = $('#res-head');
  head.style.backgroundImage = thumbs.has(set.id) ? `url("${thumbs.get(set.id)}")` : '';
  head.innerHTML = '';
  head.append(el('h2', '', `${map.title}`), el('p', '', `${map.artist} · ${map.difficulty} · ${map.keys}K${settings.rate !== 1 ? ` · ${settings.rate}x` : ''}`));
  const grade = $('#res-grade');
  grade.textContent = r.grade;
  grade.className = `grade g-${r.grade}`;
  $('#res-score').textContent = String(r.score).padStart(7, '0');
  $('#res-acc').textContent = `${r.accuracy.toFixed(2)}%${isBest && prev ? '  · new best!' : ''}${r.autoplay ? '  · autoplay' : ''}`;
  $('#res-combo').textContent = `Max combo ${r.maxCombo}`;
  const table = $('#res-table');
  table.innerHTML = '';
  JUDGEMENTS.forEach((J, i) => {
    const tr = document.createElement('tr');
    const name = el('td', '', J.name);
    name.style.color = J.color;
    tr.append(name, el('td', '', String(r.counts[i])));
    table.append(tr);
  });
}

$('#res-retry').addEventListener('click', () => { if (lastPlay) { selectedSet = lastPlay.set; selectedMap = lastPlay.map; play(); } });
$('#res-back').addEventListener('click', showLibrary);
window.addEventListener('keydown', (e) => {
  if ($('#results').hidden) return;
  if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); showLibrary(); }
  if (e.key === 'r' || e.key === 'R') $('#res-retry').click();
});

// ---------- settings modal ----------

const modal = $('#settings');
$('#settings-btn').addEventListener('click', openSettings);
modal.addEventListener('click', (e) => {
  if (e.target === modal || e.target.closest('[data-close]')) closeSettings();
});

function openSettings() {
  for (const input of modal.querySelectorAll('input[name]')) {
    if (input.type === 'checkbox') input.checked = !!settings[input.name];
    else input.value = settings[input.name];
    updateOutput(input);
  }
  renderKeybinds();
  modal.hidden = false;
}
function closeSettings() {
  listening = null;
  modal.hidden = true;
  renderDetail();
}
modal.addEventListener('input', (e) => {
  const input = e.target;
  if (!input.name) return;
  settings[input.name] = input.type === 'checkbox' ? input.checked : Number(input.value);
  updateOutput(input);
  saveSettings();
});
function updateOutput(input) {
  const out = modal.querySelector(`output[data-for="${input.name}"]`);
  if (!out) return;
  const v = Number(input.value);
  out.textContent = input.name === 'rate' ? `${v.toFixed(2)}x`
    : input.name === 'dim' || input.name === 'volume' ? `${Math.round(v * 100)}%`
      : input.name === 'offset' ? `${v > 0 ? '+' : ''}${v}` : String(v);
}

let listening = null; // { k, codes: [] }
function renderKeybinds() {
  const box = $('#keybinds');
  box.innerHTML = '';
  const modes = [...new Set([4, 7, ...mapsets.flatMap((s) => s.maps.map((m) => m.keys))])].sort((a, b) => a - b);
  for (const k of modes) {
    const row = el('div', `kb-row${listening?.k === k ? ' listening' : ''}`);
    const btn = el('button', 'kb-mode', `${k}K`);
    btn.addEventListener('click', () => { listening = { k, codes: [] }; renderKeybinds(); });
    row.append(btn);
    const codes = listening?.k === k ? listening.codes : settings.keys[k] || [];
    for (let i = 0; i < k; i++) {
      const isNext = listening?.k === k && i === listening.codes.length;
      row.append(el('kbd', isNext ? 'next' : '', codes[i] ? keyLabel(codes[i]) : '…'));
    }
    if (listening?.k === k) row.append(el('span', 'muted', 'press keys…'));
    box.append(row);
  }
}
window.addEventListener('keydown', (e) => {
  if (!listening || modal.hidden) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.code === 'Escape') { listening = null; renderKeybinds(); return; }
  if (listening.codes.includes(e.code)) return;
  listening.codes.push(e.code);
  if (listening.codes.length >= listening.k) {
    settings.keys[listening.k] = listening.codes;
    saveSettings();
    listening = null;
  }
  renderKeybinds();
}, true);

$('#clear-library').addEventListener('click', async () => {
  await clearUnits();
  mapsets = [];
  selectedSet = null;
  selectedMap = null;
  closeSettings();
  showLibrary();
  toast('Removed all saved songs.');
});

// ---------- helpers ----------

function el(tag, cls = '', text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function keyLabel(code) {
  return code.replace(/^Key/, '').replace(/^Digit/, '').replace('Semicolon', ';').replace('Space', '␣');
}
function fmtTime(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
let toastTimer;
function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------- boot ----------

(async () => {
  if (!('DecompressionStream' in window)) {
    toast('This browser is too old to open .qp files. Please update it.', 10000);
  }
  const units = await loadUnits();
  if (units.length) await addUnits(units, { persist: false });
  if (mapsets.length) select(mapsets[0]);
  showLibrary();
})();
