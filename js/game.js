// Gameplay: timing, input, judgement, scoring and canvas rendering.
import { positionAt } from './qua.js';

// Hit windows in milliseconds (either side of the note).
export const JUDGEMENTS = [
  { name: 'Marvelous', short: 'MARV', window: 18, acc: 100, score: 320, color: '#f7f3ff' },
  { name: 'Perfect', short: 'PERF', window: 43, acc: 98.25, score: 300, color: '#ffd84a' },
  { name: 'Great', short: 'GREAT', window: 76, acc: 65, score: 200, color: '#5ce0a0' },
  { name: 'Good', short: 'GOOD', window: 106, acc: 25, score: 100, color: '#4aa8ff' },
  { name: 'Okay', short: 'OKAY', window: 127, acc: -100, score: 50, color: '#c58cff' },
  { name: 'Miss', short: 'MISS', window: 164, acc: -50, score: 0, color: '#ff4f6a' },
];
const MISS = JUDGEMENTS.length - 1;
const MISS_WINDOW = JUDGEMENTS[MISS].window;
const RELEASE_SCALE = 1.5; // long note releases are a bit more forgiving

// Lane colour patterns per key count (original palette).
const PALETTE = { a: '#7ad7ff', b: '#ff8fd0', c: '#ffd166', s: '#ff7b5c' };
const LANE_PATTERNS = {
  1: 'c', 2: 'aa', 3: 'aca', 4: 'abba', 5: 'abcba', 6: 'abaaba', 7: 'abacaba',
  8: 'abacabaa', 9: 'abacacaba', 10: 'abacaacaba',
};

export function gradeFor(acc, judgements) {
  if (acc >= 100 || (judgements && judgements.slice(1).every((n) => n === 0))) return 'X';
  if (acc >= 99) return 'SS';
  if (acc >= 95) return 'S';
  if (acc >= 90) return 'A';
  if (acc >= 80) return 'B';
  if (acc >= 70) return 'C';
  return 'D';
}

export class Game {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} chart       parsed .qua chart
   * @param {AudioBuffer} audio
   * @param {HTMLImageElement|null} background
   * @param {object} settings    { speed, offset, rate, keys: string[], downscroll, ignoreSv, autoplay, dim, laneWidth }
   * @param {{onEnd: Function, onPause: Function}} hooks
   */
  constructor(canvas, chart, audio, background, settings, hooks) {
    this.canvas = canvas;
    this.ctx2d = canvas.getContext('2d');
    this.chart = chart;
    this.audio = audio;
    this.bg = background;
    this.settings = settings;
    this.hooks = hooks;
    this.keys = chart.keys;
    this.keyMap = new Map(settings.keys.map((code, lane) => [code, lane]));
    this.pattern = (LANE_PATTERNS[this.keys] || 'a'.repeat(this.keys)).split('');
    if (chart.hasScratch) this.pattern[0] = 's';

    this.svGroups = settings.ignoreSv ? null : chart.sv;
    this.notes = chart.notes.map((n) => {
      const segs = this.segsFor(n.group);
      return {
        ...n,
        pos: positionAt(segs, n.start),
        endPos: n.end ? positionAt(segs, n.end) : 0,
        hit: false, // head judged
        held: false, // currently holding a long note
        done: false, // fully judged (head and tail)
        headJudge: -1,
      };
    });
    this.laneNotes = Array.from({ length: this.keys }, () => []);
    for (const n of this.notes) this.laneNotes[n.lane].push(n);
    this.laneCursor = new Array(this.keys).fill(0);
    this.pressed = new Array(this.keys).fill(false);
    this.laneFlash = new Array(this.keys).fill(-1e9);

    this.totalJudgements = this.notes.reduce((s, n) => s + (n.end ? 2 : 1), 0);
    this.counts = new Array(JUDGEMENTS.length).fill(0);
    this.judged = 0;
    this.accSum = 0;
    this.scoreSum = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.hitErrors = []; // {t, err, j}
    this.lastJudge = null; // {j, t}

    this.running = false;
    this.paused = false;
    this.finished = false;

    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    this.frame = this.frame.bind(this);
    this.onResize = this.onResize.bind(this);
  }

  segsFor(group) {
    if (!this.svGroups) return this.chart.flatSv;
    return this.svGroups[group] || this.svGroups.$Default;
  }

  // ---------- lifecycle ----------

  async start() {
    this.actx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    if (this.actx.state === 'suspended') await this.actx.resume();
    this.gain = this.actx.createGain();
    this.gain.gain.value = this.settings.volume ?? 0.8;
    this.gain.connect(this.actx.destination);

    const rate = this.settings.rate || 1;
    const firstNote = this.notes.length ? this.notes[0].start : 0;
    // Give at least ~2 seconds before the first note.
    const leadIn = Math.max(0.6, 2 - firstNote / 1000 / rate);
    this.startAt = this.actx.currentTime + leadIn;
    this.source = this.actx.createBufferSource();
    this.source.buffer = this.audio;
    this.source.playbackRate.value = rate;
    this.source.connect(this.gain);
    this.source.start(this.startAt);
    this.endTime = Math.max(this.chart.lastTime, 0) + 1500;

    this.anchor = { audio: this.actx.currentTime, perf: performance.now() };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);
    this.onResize();
    this.running = true;
    requestAnimationFrame(this.frame);
  }

  destroy() {
    this.running = false;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);
    try { this.source?.stop(); } catch { /* already stopped */ }
    this.actx?.close();
  }

  pause() {
    if (this.paused || this.finished) return;
    this.paused = true;
    this.actx.suspend();
    this.pressed.fill(false);
    this.hooks.onPause?.();
  }

  async resume() {
    if (!this.paused) return;
    await this.actx.resume();
    this.anchor = { audio: this.actx.currentTime, perf: performance.now() };
    this.paused = false;
    this.hooks.onResume?.();
  }

  /** Current song time in ms, smoothed between audio clock updates. */
  now() {
    const a = this.actx;
    const perf = performance.now();
    if (a.currentTime !== this.anchor.audio) this.anchor = { audio: a.currentTime, perf };
    let t = this.anchor.audio + (this.paused ? 0 : (perf - this.anchor.perf) / 1000);
    // Don't let extrapolation run ahead of the clock by more than one frame-ish.
    t = Math.min(t, a.currentTime + 0.05);
    const latency = (a.outputLatency || a.baseLatency || 0);
    return (t - this.startAt - latency) * 1000 * (this.settings.rate || 1) - (this.settings.offset || 0);
  }

  onResize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = w;
    this.h = h;
  }

  // ---------- input ----------

  onKeyDown(e) {
    if (e.code === 'Escape') {
      e.preventDefault();
      if (this.paused) this.resume(); else this.pause();
      return;
    }
    const lane = this.keyMap.get(e.code);
    if (lane === undefined) return;
    e.preventDefault();
    if (e.repeat || this.paused || this.settings.autoplay) return;
    this.pressed[lane] = true;
    this.laneFlash[lane] = performance.now();
    this.press(lane, this.now());
  }

  onKeyUp(e) {
    const lane = this.keyMap.get(e.code);
    if (lane === undefined) return;
    e.preventDefault();
    if (this.settings.autoplay) return;
    this.pressed[lane] = false;
    if (!this.paused) this.release(lane, this.now());
  }

  /** Next note in a lane whose head hasn't been judged yet. */
  nextNote(lane) {
    const list = this.laneNotes[lane];
    let i = this.laneCursor[lane];
    while (i < list.length && list[i].hit) i++;
    this.laneCursor[lane] = i;
    return list[i];
  }

  press(lane, t) {
    const n = this.nextNote(lane);
    if (!n) return;
    const err = t - n.start;
    if (err < -MISS_WINDOW) return; // way too early: ignore (no penalty)
    const j = judgeFor(Math.abs(err), 1);
    n.hit = true;
    n.headJudge = j;
    this.record(j, err, t);
    if (n.end && j !== MISS) n.held = true;
    else if (n.end) { this.record(MISS, null, t); n.done = true; }
    else n.done = true;
  }

  release(lane, t) {
    // Find a long note currently held in this lane.
    const n = this.laneNotes[lane].find((x) => x.held);
    if (!n) return;
    n.held = false;
    n.done = true;
    const err = t - n.end;
    if (err < -MISS_WINDOW * RELEASE_SCALE) {
      this.record(MISS, null, t); // let go far too early
      return;
    }
    const j = judgeFor(Math.abs(err), RELEASE_SCALE);
    this.record(j, null, t);
  }

  record(j, err, t) {
    this.counts[j]++;
    this.judged++;
    this.accSum += JUDGEMENTS[j].acc;
    this.scoreSum += JUDGEMENTS[j].score;
    if (j === MISS) this.combo = 0;
    else {
      this.combo++;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    }
    if (err !== null) this.hitErrors.push({ t, err, j, at: performance.now() });
    if (this.hitErrors.length > 40) this.hitErrors.shift();
    this.lastJudge = { j, at: performance.now() };
  }

  get accuracy() {
    if (!this.judged) return 100;
    return Math.max(0, this.accSum / this.judged);
  }

  get score() {
    return Math.round((this.scoreSum / (this.totalJudgements * 320 || 1)) * 1_000_000);
  }

  // ---------- per-frame update ----------

  update(t) {
    for (let lane = 0; lane < this.keys; lane++) {
      const list = this.laneNotes[lane];
      // Autoplay presses notes right on time.
      if (this.settings.autoplay) {
        for (let i = this.laneCursor[lane]; i < list.length; i++) {
          const n = list[i];
          if (n.start > t) break;
          if (!n.hit) {
            this.laneFlash[lane] = performance.now();
            this.press(lane, n.start);
            this.pressed[lane] = !!n.end;
          }
        }
        const held = list.find((x) => x.held);
        if (held && t >= held.end) { this.release(lane, held.end); this.pressed[lane] = false; }
      }

      // Heads that scrolled past the miss window.
      for (let i = this.laneCursor[lane]; i < list.length; i++) {
        const n = list[i];
        if (n.start + MISS_WINDOW >= t) break;
        if (!n.hit) {
          n.hit = true;
          n.headJudge = MISS;
          n.done = true;
          this.record(MISS, null, t);
          if (n.end) this.record(MISS, null, t);
        }
      }
      // Long notes held well past their end count as a clean release.
      for (const n of list) {
        if (n.held && t > n.end + JUDGEMENTS[1].window * RELEASE_SCALE) {
          n.held = false;
          n.done = true;
          this.record(1, null, t);
        }
      }
    }

    if (!this.finished && t > this.endTime && this.notes.every((n) => n.done || n.hit && !n.held)) {
      this.finished = true;
      this.running = false;
      setTimeout(() => this.hooks.onEnd?.(this.results()), 400);
    }
  }

  results() {
    return {
      score: this.score,
      accuracy: this.accuracy,
      maxCombo: this.maxCombo,
      counts: [...this.counts],
      grade: gradeFor(this.accuracy, this.counts),
      autoplay: !!this.settings.autoplay,
      total: this.totalJudgements,
    };
  }

  frame() {
    if (!this.running) return;
    const t = this.now();
    if (!this.paused) this.update(t);
    this.draw(t);
    requestAnimationFrame(this.frame);
  }

  // ---------- drawing ----------

  layout() {
    const s = this.settings;
    const laneW = Math.min(s.laneWidth || 84, (this.w * 0.9) / this.keys);
    const fieldW = laneW * this.keys;
    const x0 = Math.round((this.w - fieldW) / 2);
    const hitY = s.downscroll === false ? 110 : this.h - 110;
    return { laneW, fieldW, x0, hitY, noteH: Math.max(14, laneW * 0.32) };
  }

  draw(t) {
    const g = this.ctx2d;
    const { w, h } = this;
    const { laneW, fieldW, x0, hitY, noteH } = this.layout();
    const down = this.settings.downscroll !== false;
    const dir = down ? 1 : -1;
    const pxPerMs = ((this.settings.speed || 20) * h) / 20000;

    // Background
    g.fillStyle = '#07060d';
    g.fillRect(0, 0, w, h);
    if (this.bg) {
      const scale = Math.max(w / this.bg.width, h / this.bg.height);
      const bw = this.bg.width * scale;
      const bh = this.bg.height * scale;
      g.globalAlpha = 1 - (this.settings.dim ?? 0.75);
      g.drawImage(this.bg, (w - bw) / 2, (h - bh) / 2, bw, bh);
      g.globalAlpha = 1;
    }

    // Playfield
    g.fillStyle = 'rgba(6, 5, 14, 0.82)';
    g.fillRect(x0, 0, fieldW, h);
    const nowPerf = performance.now();
    for (let lane = 0; lane < this.keys; lane++) {
      const lx = x0 + lane * laneW;
      if (lane > 0) {
        g.fillStyle = 'rgba(255,255,255,0.05)';
        g.fillRect(lx, 0, 1, h);
      }
      // Key light
      const since = nowPerf - this.laneFlash[lane];
      const glow = this.pressed[lane] ? 1 : Math.max(0, 1 - since / 160);
      if (glow > 0) {
        const grad = g.createLinearGradient(0, hitY, 0, hitY - dir * h * 0.45);
        const c = PALETTE[this.pattern[lane]];
        grad.addColorStop(0, hexA(c, 0.32 * glow));
        grad.addColorStop(1, hexA(c, 0));
        g.fillStyle = grad;
        if (down) g.fillRect(lx, hitY - h * 0.45, laneW, h * 0.45);
        else g.fillRect(lx, hitY, laneW, h * 0.45);
      }
    }
    g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.lineWidth = 1;
    g.strokeRect(x0 + 0.5, -1, fieldW - 1, h + 2);

    // Receptors
    for (let lane = 0; lane < this.keys; lane++) {
      const lx = x0 + lane * laneW;
      const c = PALETTE[this.pattern[lane]];
      roundRect(g, lx + 4, hitY - noteH / 2, laneW - 8, noteH, noteH / 2.4);
      g.lineWidth = 2;
      g.strokeStyle = this.pressed[lane] ? c : hexA(c, 0.45);
      g.stroke();
      if (this.pressed[lane]) { g.fillStyle = hexA(c, 0.25); g.fill(); }
    }

    // Notes
    const curPos = {};
    const posNow = (group) => {
      if (!(group in curPos)) curPos[group] = positionAt(this.segsFor(group), t);
      return curPos[group];
    };
    const toY = (pos, group) => hitY - dir * (pos - posNow(group)) * pxPerMs;

    for (let lane = 0; lane < this.keys; lane++) {
      const list = this.laneNotes[lane];
      const lx = x0 + lane * laneW;
      const c = PALETTE[this.pattern[lane]];
      // Look back a bit for long notes still on screen.
      let i = Math.max(0, this.laneCursor[lane] - 8);
      for (; i < list.length; i++) {
        const n = list[i];
        if (n.done && !n.held) continue;
        if (n.start > t + 12000 / (this.settings.rate || 1) && !this.svGroups) break;
        const headPos = n.held ? Math.max(posNow(n.group), n.pos) : n.pos;
        let yHead = toY(headPos, n.group);
        if (n.held) yHead = hitY;
        if (n.end) {
          const yEnd = toY(n.endPos, n.group);
          const top = Math.min(yHead, yEnd);
          const bot = Math.max(yHead, yEnd);
          if (bot > -noteH && top < h + noteH) {
            const missed = n.headJudge === MISS;
            g.fillStyle = hexA(c, missed ? 0.15 : n.held ? 0.55 : 0.38);
            g.fillRect(lx + laneW * 0.18, top, laneW * 0.64, bot - top);
            // tail cap
            roundRect(g, lx + laneW * 0.18, yEnd - noteH * 0.2, laneW * 0.64, noteH * 0.4, 4);
            g.fillStyle = hexA(c, missed ? 0.25 : 0.8);
            g.fill();
          }
        }
        if (yHead < -noteH * 2 || yHead > h + noteH * 2) {
          // Without SV, notes beyond the bottom/top in scroll order are off-screen.
          if (!this.svGroups && ((down && yHead < -noteH * 2) || (!down && yHead > h + noteH * 2))) break;
          continue;
        }
        drawNote(g, lx, yHead, laneW, noteH, c, n.headJudge === MISS);
      }
    }

    this.drawHud(t, x0, fieldW, hitY, down);
  }

  drawHud(t, x0, fieldW, hitY, down) {
    const g = this.ctx2d;
    const { w, h } = this;
    const cx = x0 + fieldW / 2;
    const nowPerf = performance.now();

    // Judgement + combo
    if (this.lastJudge && nowPerf - this.lastJudge.at < 600) {
      const age = (nowPerf - this.lastJudge.at) / 600;
      const J = JUDGEMENTS[this.lastJudge.j];
      const pop = 1 + Math.max(0, 0.25 - age) * 0.8;
      g.save();
      g.globalAlpha = 1 - age * age;
      g.translate(cx, h * 0.42);
      g.scale(pop, pop);
      g.fillStyle = J.color;
      g.font = '800 30px "Trebuchet MS", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.shadowColor = J.color;
      g.shadowBlur = 16;
      g.fillText(J.short, 0, 0);
      g.restore();
    }
    if (this.combo >= 3) {
      g.fillStyle = 'rgba(255,255,255,0.9)';
      g.font = '700 46px "Trebuchet MS", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(this.combo), cx, h * 0.42 + 46);
    }

    // Hit error meter
    const meterY = down ? hitY + 52 : hitY - 52;
    const meterW = Math.min(fieldW, 240);
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.fillRect(cx - meterW / 2, meterY, meterW, 2);
    g.fillStyle = 'rgba(255,255,255,0.6)';
    g.fillRect(cx - 1, meterY - 7, 2, 16);
    for (const e of this.hitErrors) {
      const age = (nowPerf - e.at) / 4000;
      const x = cx + (e.err / MISS_WINDOW) * (meterW / 2);
      g.globalAlpha = Math.max(0, 1 - age);
      g.fillStyle = JUDGEMENTS[e.j].color;
      g.fillRect(x - 1, meterY - 6, 2, 14);
    }
    g.globalAlpha = 1;

    // Score / accuracy (top right)
    g.textAlign = 'right';
    g.textBaseline = 'top';
    g.fillStyle = '#fff';
    g.font = '700 34px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    g.fillText(String(this.score).padStart(7, '0'), w - 24, 18);
    g.font = '600 20px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillText(`${this.accuracy.toFixed(2)}%`, w - 24, 60);

    // Judgement counts (left of the playfield)
    g.textAlign = 'left';
    g.font = '600 14px ui-monospace, Menlo, Consolas, monospace';
    JUDGEMENTS.forEach((J, i) => {
      g.fillStyle = J.color;
      g.fillText(`${J.short.padEnd(5)} ${this.counts[i]}`, 20, h / 2 - 60 + i * 20);
    });

    // Progress bar
    const p = Math.min(1, Math.max(0, t / Math.max(1, this.chart.lastTime)));
    g.fillStyle = 'rgba(255,255,255,0.1)';
    g.fillRect(0, h - 4, w, 4);
    g.fillStyle = '#7ad7ff';
    g.fillRect(0, h - 4, w * p, 4);

    if (this.settings.autoplay) {
      g.textAlign = 'left';
      g.fillStyle = 'rgba(255,255,255,0.55)';
      g.font = '600 14px system-ui, sans-serif';
      g.fillText('AUTOPLAY', 20, 20);
    }
    if (t < 0) {
      g.textAlign = 'center';
      g.fillStyle = 'rgba(255,255,255,0.7)';
      g.font = '600 16px system-ui, sans-serif';
      g.fillText(`${this.chart.artist} - ${this.chart.title}  [${this.chart.difficulty}]`, cx, h * 0.25);
    }
  }
}

function judgeFor(absErr, scale) {
  for (let i = 0; i < JUDGEMENTS.length; i++) {
    if (absErr <= JUDGEMENTS[i].window * scale) return i;
  }
  return MISS;
}

function drawNote(g, lx, y, laneW, noteH, c, missed) {
  const x = lx + 4;
  const nw = laneW - 8;
  roundRect(g, x, y - noteH / 2, nw, noteH, noteH / 2.4);
  const grad = g.createLinearGradient(0, y - noteH / 2, 0, y + noteH / 2);
  grad.addColorStop(0, missed ? hexA(c, 0.25) : '#ffffff');
  grad.addColorStop(0.35, missed ? hexA(c, 0.25) : c);
  grad.addColorStop(1, missed ? hexA(c, 0.15) : hexA(c, 0.75));
  g.fillStyle = grad;
  g.fill();
}

function roundRect(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
