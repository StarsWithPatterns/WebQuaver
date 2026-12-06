// Parser for Quaver .qua chart files (YAML) into a normalized chart object.
import { load as loadYaml } from '../vendor/js-yaml.mjs';

/**
 * @typedef {{start: number, end: number, lane: number, group: string}} Note
 * @typedef {{t: number, pos: number, mult: number}} SvSeg
 */

/** Parse the text of a .qua file. */
export function parseQua(text) {
  // Some exports start with a BOM; js-yaml handles it, but strip just in case.
  const raw = loadYaml(text.replace(/^﻿/, '')) || {};
  if (typeof raw !== 'object') throw new Error('Not a valid .qua file');

  const mode = String(raw.Mode ?? 'Keys4');
  const baseKeys = parseInt(mode.replace(/\D/g, ''), 10) || 4;
  const keys = baseKeys + (raw.HasScratchKey ? 1 : 0);

  const timingPoints = (raw.TimingPoints || [])
    .map((tp) => ({ t: num(tp.StartTime), bpm: num(tp.Bpm, 0) }))
    .filter((tp) => tp.bpm > 0)
    .sort((a, b) => a.t - b.t);

  const notes = (raw.HitObjects || [])
    .map((h) => {
      const start = num(h.StartTime);
      const end = num(h.EndTime);
      return {
        start,
        end: end > start ? end : 0,
        lane: Math.min(Math.max(num(h.Lane, 1), 1), keys) - 1,
        group: h.TimingGroup ? String(h.TimingGroup) : '$Default',
      };
    })
    .sort((a, b) => a.start - b.start || a.lane - b.lane);

  const lastTime = notes.reduce((m, n) => Math.max(m, n.end || n.start), 0);

  // Scroll velocity groups. Older maps only have top-level SliderVelocities;
  // newer ones can also have named TimingGroups with their own SVs.
  const ignoreBpm = raw.BPMDoesNotAffectScrollVelocity !== false;
  const groups = {};
  groups.$Default = buildSv(
    num(raw.InitialScrollVelocity, 1),
    raw.SliderVelocities || [],
    ignoreBpm ? null : timingPoints,
    lastTime,
  );
  if (raw.TimingGroups && typeof raw.TimingGroups === 'object') {
    for (const [name, g] of Object.entries(raw.TimingGroups)) {
      if (!g || name === '$Default' || name === '$Global') continue;
      groups[name] = buildSv(
        num(g.InitialScrollVelocity, 1),
        g.ScrollVelocities || g.SliderVelocities || [],
        ignoreBpm ? null : timingPoints,
        lastTime,
      );
    }
  }
  const flat = [{ t: 0, pos: 0, mult: 1 }];

  return {
    title: str(raw.Title, 'Untitled'),
    artist: str(raw.Artist, 'Unknown artist'),
    creator: str(raw.Creator, ''),
    difficulty: str(raw.DifficultyName, ''),
    source: str(raw.Source, ''),
    audioFile: str(raw.AudioFile, ''),
    backgroundFile: str(raw.BackgroundFile, ''),
    previewTime: num(raw.SongPreviewTime, 0),
    mapId: raw.MapId ?? null,
    mapSetId: raw.MapSetId ?? null,
    keys,
    hasScratch: !!raw.HasScratchKey,
    timingPoints,
    notes,
    lastTime,
    sv: groups,
    flatSv: flat,
    stats: chartStats(notes, lastTime),
  };
}

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function str(v, d) {
  return v === undefined || v === null || v === '' ? d : String(v);
}

/**
 * Build cumulative position segments from SV changes.
 * Position units are milliseconds at 1.0x.
 */
function buildSv(initial, svs, timingPoints, lastTime) {
  let changes = svs
    .map((s) => ({ t: num(s.StartTime), mult: num(s.Multiplier, 0) }))
    .sort((a, b) => a.t - b.t);

  // Maps that let BPM affect scroll speed: scale by bpm / dominant bpm.
  if (timingPoints && timingPoints.length > 1) {
    const dominant = dominantBpm(timingPoints, lastTime);
    const times = [...new Set([...changes.map((c) => c.t), ...timingPoints.map((tp) => tp.t)])].sort((a, b) => a - b);
    const baseInitial = initial;
    const svAt = (t) => {
      let m = baseInitial;
      for (const c of changes) { if (c.t <= t) m = c.mult; else break; }
      return m;
    };
    const bpmAt = (t) => {
      let b = timingPoints[0].bpm;
      for (const tp of timingPoints) { if (tp.t <= t) b = tp.bpm; else break; }
      return b;
    };
    const firstTp = timingPoints[0].t;
    initial = initial * (timingPoints[0].bpm / dominant);
    changes = times.filter((t) => t >= firstTp).map((t) => ({ t, mult: svAt(t) * (bpmAt(t) / dominant) }));
  }

  // Positions before the first segment extrapolate with `initial`.
  const t0 = Math.min(0, changes.length ? changes[0].t : 0);
  const segs = [{ t: t0, pos: 0, mult: initial }];
  let lastT = t0;
  let lastPos = 0;
  let lastMult = initial;
  for (const c of changes) {
    const pos = lastPos + (c.t - lastT) * lastMult;
    segs.push({ t: c.t, pos, mult: c.mult });
    lastT = c.t;
    lastPos = pos;
    lastMult = c.mult;
  }
  return segs;
}

function dominantBpm(tps, lastTime) {
  const dur = new Map();
  for (let i = 0; i < tps.length; i++) {
    const end = i + 1 < tps.length ? tps[i + 1].t : Math.max(lastTime, tps[i].t);
    const key = Math.round(tps[i].bpm * 1000) / 1000;
    dur.set(key, (dur.get(key) || 0) + Math.max(0, end - tps[i].t));
  }
  let best = tps[0].bpm;
  let bestDur = -1;
  for (const [bpm, d] of dur) if (d > bestDur) { best = bpm; bestDur = d; }
  return best;
}

/** Track position (ms at 1.0x) at time t for a segment list. */
export function positionAt(segs, t) {
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].t <= t) lo = mid; else hi = mid - 1;
  }
  const s = segs[lo];
  return s.pos + (t - s.t) * s.mult;
}

function chartStats(notes, lastTime) {
  const lns = notes.filter((n) => n.end).length;
  const first = notes.length ? notes[0].start : 0;
  const lengthSec = Math.max(0, (lastTime - first) / 1000);
  return {
    notes: notes.length,
    longNotes: lns,
    lengthMs: lastTime,
    nps: lengthSec > 0 ? notes.length / lengthSec : 0,
  };
}
