// One-time listening: capture up to a minute of the noise through the
// microphone, keep only its frequency shape, and fit a mask to that shape.
// No audio samples are stored or sent anywhere: each analyser frame is reduced
// to 24 band powers and the raw frame is dropped.
import { maskResponse } from './engine.js';
import { MEASURED_TEMPLATE, MEASURED_BANDS } from './presets.js';

export const ANALYSIS_CENTERS = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000];
// Phone microphones read low below about this frequency, so the measured low end
// is not trusted: the mask holds its 100 Hz level from there down.
export const LOW_RELIABLE_HZ = 100;
export const FFT_SIZE = 8192;
const R = Math.pow(2, 1 / 6);

export class SpectrumAccumulator {
  constructor(sampleRate, fftSize = FFT_SIZE) {
    const binHz = sampleRate / fftSize;
    const nBins = fftSize / 2;
    this.ranges = ANALYSIS_CENTERS.map((fc) => {
      const lo = Math.max(1, Math.ceil(fc / R / binHz));
      const hi = Math.min(nBins - 1, Math.max(lo, Math.floor((fc * R) / binHz)));
      return [lo, hi];
    });
    this.widths = ANALYSIS_CENTERS.map((fc) => fc * (R - 1 / R));
    this.frames = []; // per frame: mean power density in each band
    this.energy = []; // per frame: broadband energy, used to pick the loudest frames
  }

  get count() { return this.frames.length; }

  // `db` is an analyser frame: one dB value per FFT bin (-Infinity allowed).
  addFrame(db) {
    const n = ANALYSIS_CENTERS.length;
    const f = new Float64Array(n);
    let e = 0;
    for (let k = 0; k < n; k++) {
      const [lo, hi] = this.ranges[k];
      let sum = 0;
      for (let b = lo; b <= hi; b++) { const v = db[b]; if (Number.isFinite(v)) sum += Math.pow(10, v / 10); }
      f[k] = sum / (hi - lo + 1);
      e += f[k] * this.widths[k];
    }
    this.frames.push(f);
    this.energy.push(e);
  }

  // Mean spectrum over everything heard so far, in dB (for the live graph).
  average() {
    const n = ANALYSIS_CENTERS.length;
    const out = new Array(n).fill(-120);
    if (!this.count) return out;
    for (let k = 0; k < n; k++) {
      let s = 0;
      for (const f of this.frames) s += f[k];
      out[k] = 10 * Math.log10(Math.max(s / this.count, 1e-20));
    }
    return out;
  }

  // Shape of what was heard. If the noise comes in bursts (some frames at least
  // 6 dB above the median frame, and at least 5% of frames), the mask follows the
  // bursts, not the quiet between them. Otherwise it follows the average of every
  // frame. Picking "the loudest frames" of a steady noise would only select random
  // fluctuations and tilt the shape toward the low end, so steady noise is never
  // filtered that way.
  profile() {
    if (!this.count) return null;
    const n = ANALYSIS_CENTERS.length;
    const sorted = this.energy.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const events = [];
    this.energy.forEach((e, i) => { if (median > 0 && e > median * 4) events.push(i); }); // 4x power = 6 dB
    const bursty = events.length >= 3 && events.length >= this.count * 0.05;
    const use = bursty ? events : this.frames.map((_, i) => i);
    const db = new Array(n);
    for (let k = 0; k < n; k++) {
      let s = 0;
      for (const i of use) s += this.frames[i][k];
      db[k] = 10 * Math.log10(Math.max(s / use.length, 1e-20));
    }
    return { fc: ANALYSIS_CENTERS.slice(), db, frames: this.count, mode: bursty ? 'bursts' : 'steady', eventFrames: events.length };
  }
}

export class Capture {
  constructor({ openSource, frameMs = 100, minSeconds = 5, maxSeconds = 60, quietRms = 0.0005, onFrame = () => {}, onDone = () => {} }) {
    Object.assign(this, { openSource, frameMs, minSeconds, maxSeconds, quietRms, onFrame, onDone });
    this.state = 'idle';
    this.source = null;
    this.acc = null;
    this.timer = null;
    this.result = null;
    this.maxRms = 0;
  }

  get elapsed() { return this.t0 ? (Date.now() - this.t0) / 1000 : 0; }

  async start() {
    this.source = await this.openSource(); // rejects if the microphone is refused
    this.acc = new SpectrumAccumulator(this.source.sampleRate, this.source.fftSize);
    this.t0 = Date.now();
    this.state = 'listening';
    this.timer = setInterval(() => this._tick(), this.frameMs);
  }

  _tick() {
    if (this.state !== 'listening') return;
    const { db, rms } = this.source.read();
    this.acc.addFrame(db);
    if (rms > this.maxRms) this.maxRms = rms;
    this.onFrame(this);
    if (this.elapsed >= this.maxSeconds) this.finish();
  }

  _release() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.source) { try { this.source.close(); } catch { /* already closed */ } this.source = null; }
  }

  live() { return this.acc ? this.acc.average() : null; }

  finish() {
    if (this.state !== 'listening') return this.result;
    const seconds = this.elapsed;
    this._release();
    this.state = 'done';
    if (seconds < this.minSeconds || this.acc.count < 3) this.result = { ok: false, reason: 'too_short', seconds };
    else if (this.maxRms < this.quietRms) this.result = { ok: false, reason: 'too_quiet', seconds };
    else this.result = { ok: true, seconds, profile: this.acc.profile() };
    this.onDone(this.result);
    return this.result;
  }

  // Abandon without a result (user cancelled, or the app went to the background).
  cancel() {
    if (this.state !== 'listening') return;
    this._release();
    this.state = 'done';
    this.result = { ok: false, reason: 'cancelled', seconds: this.elapsed };
  }
}

// Real microphone, with the phone's voice processing switched off so the
// spectrum is not reshaped before we see it. The mic is never routed to the
// speaker. close() releases the microphone.
export async function openMicSource({ mediaDevices, createContext } = {}) {
  const md = mediaDevices || (typeof navigator !== 'undefined' ? navigator.mediaDevices : null);
  if (!md || !md.getUserMedia) {
    const e = new Error('Microphone not available');
    e.name = 'NotSupportedError';
    throw e;
  }
  const mk = createContext || (() => new (window.AudioContext || window.webkitAudioContext)());
  const setSession = (t) => { try { if (typeof navigator !== 'undefined' && navigator.audioSession) navigator.audioSession.type = t; } catch { /* unsupported */ } };
  setSession('play-and-record');
  const stream = await md.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  let ctx = null;
  try {
    ctx = mk();
    if (ctx.state === 'suspended' && ctx.resume) { try { await ctx.resume(); } catch { /* retried by the first read */ } }
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = FFT_SIZE;
    an.smoothingTimeConstant = 0;
    src.connect(an);
    const db = new Float32Array(an.frequencyBinCount);
    const td = new Float32Array(an.fftSize);
    return {
      sampleRate: ctx.sampleRate,
      fftSize: an.fftSize,
      read() {
        an.getFloatFrequencyData(db);
        an.getFloatTimeDomainData(td);
        let s = 0;
        for (let i = 0; i < td.length; i++) s += td[i] * td[i];
        return { db, rms: Math.sqrt(s / td.length) };
      },
      close() {
        stream.getTracks().forEach((t) => t.stop());
        try { src.disconnect(); } catch { /* already gone */ }
        if (ctx.close) ctx.close().catch(() => {});
        setSession('playback');
      },
    };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    if (ctx && ctx.close) ctx.close().catch(() => {});
    setSession('playback');
    throw e;
  }
}

// Fit the measured mask: choose white, pink or brown as the base noise, then
// adjust eight octave bands until the mask's shape follows the measured shape.
// `ctx` only supplies filter nodes for the response calculation.
export function fitMask(ctx, profile) {
  const fc = ANALYSIS_CENTERS;
  const n = fc.length;
  const hold = fc.indexOf(LOW_RELIABLE_HZ);
  const raw = fc.map((f, k) => (f < LOW_RELIABLE_HZ ? profile.db[hold] : profile.db[k]));
  const max = Math.max(...raw);
  const target = raw.map((v) => Math.max(-45, v - max));
  const live = target.map((v) => v > -35);
  const freqs = Float32Array.from(fc);
  const bandIdx = MEASURED_BANDS.map((b) => fc.indexOf(b.f));
  let best = null;
  for (const base of ['white', 'pink', 'brown']) {
    const preset = { ...MEASURED_TEMPLATE, base };
    let gains = new Array(MEASURED_BANDS.length).fill(0);
    let diff = new Array(n).fill(0);
    let offset = 0;
    for (let iter = 0; iter < 60; iter++) {
      const resp = maskResponse(ctx, preset, gains, freqs);
      let num = 0, cnt = 0;
      for (let k = 0; k < n; k++) { diff[k] = target[k] - resp[k]; if (live[k]) { num += diff[k]; cnt++; } }
      offset = cnt ? num / cnt : 0;
      gains = gains.map((g, i) => Math.max(-30, Math.min(18, g + 0.6 * (diff[bandIdx[i]] - offset))));
      const mean = gains.reduce((a, b) => a + b, 0) / gains.length;
      gains = gains.map((g) => g - mean); // a uniform shift changes nothing audible; keep gains centered
    }
    const resp = maskResponse(ctx, preset, gains, freqs);
    let se = 0, cnt = 0, num = 0;
    for (let k = 0; k < n; k++) if (live[k]) { num += target[k] - resp[k]; cnt++; }
    const off = cnt ? num / cnt : 0;
    for (let k = 0; k < n; k++) if (live[k]) { se += (target[k] - resp[k] - off) ** 2; }
    const err = Math.sqrt(se / Math.max(cnt, 1));
    if (!best || err < best.rmsErrorDb) best = { base, gains: gains.map((g) => Math.round(g * 10) / 10), rmsErrorDb: err };
  }
  return best;
}
