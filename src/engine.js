// Sound engine. All audio is synthesized in real time, so there is no loop
// point to hear: each noise buffer is made seamless by crossfading its tail
// into its head, and the filters shaping it never restart.
import { PRESET_BY_ID, CUSTOM_BANDS, MEASURED_TEMPLATE } from './presets.js';

export const BUFFER_RMS = 0.2; // RMS of the raw noise buffers
export const TARGET_RMS = 0.12; // RMS of every preset after trim, at master gain 1
const BROWN_LEAK = 0.004;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generate(type, x, rng) {
  const n = x.length;
  if (type === 'white') {
    for (let i = 0; i < n; i++) x[i] = rng() * 2 - 1;
  } else if (type === 'pink') {
    // Paul Kellet's refined pink filter (about -3 dB per octave).
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = rng() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      x[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    }
  } else if (type === 'brown') {
    // Leaky integrator: -6 dB per octave above roughly 30 Hz.
    let y = 0;
    for (let i = 0; i < n; i++) {
      const w = rng() * 2 - 1;
      y = (y + BROWN_LEAK * w) / (1 + BROWN_LEAK);
      x[i] = y;
    }
  } else {
    throw new Error('Unknown noise type: ' + type);
  }
}

// Stereo noise buffer whose end flows straight back into its start.
export function buildNoiseBuffer(ctx, type, seconds = 8, rng = Math.random) {
  const sr = ctx.sampleRate;
  const N = Math.floor(seconds * sr);
  const F = Math.floor(sr * 1.0); // crossfade length
  const W = Math.floor(sr * 0.5); // warm-up, discarded
  const buf = ctx.createBuffer(2, N, sr);
  for (let ch = 0; ch < 2; ch++) {
    const x = new Float32Array(N + F + W);
    generate(type, x, rng);
    const out = new Float32Array(N);
    for (let i = 0; i < N; i++) out[i] = x[W + i];
    for (let i = 0; i < F; i++) {
      const t = i / F;
      // Head fades in while the sample sequence that continues the tail fades out.
      out[i] = x[W + i] * Math.sin((t * Math.PI) / 2) + x[W + N + i] * Math.cos((t * Math.PI) / 2);
    }
    let sum = 0;
    for (let i = 0; i < N; i++) sum += out[i] * out[i];
    const k = BUFFER_RMS / Math.sqrt(sum / N);
    const dest = buf.getChannelData(ch);
    for (let i = 0; i < N; i++) dest[i] = out[i] * k;
  }
  return buf;
}

function makeFilter(ctx, type, f, q = 0.7071, gain = 0) {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = f;
  // Web Audio takes lowpass/highpass Q in dB: -3.0103 dB is the maximally flat
  // (Butterworth) shape. Peaking Q is a plain ratio.
  node.Q.value = type === 'lowpass' || type === 'highpass' ? -3.0103 : q;
  node.gain.value = gain;
  return node;
}

// Adjustable peaking bands for a preset: Custom uses its five sliders, a
// measured mask uses its fitted octave bands. Other presets have none.
function bandDefs(preset) {
  if (preset.bands) return preset.bands;
  if (preset.id === 'custom') return CUSTOM_BANDS.map((b) => ({ f: b.f, q: 1.0 }));
  return null;
}

// One playing mask: source -> highpass -> lowpass -> (bands) -> trim -> fade -> dest
export function createVoice(ctx, preset, buffer, dest, opts = {}) {
  const { stopAt = null, startFade = 1 } = opts;
  const gains = opts.bandGains ?? opts.customGains ?? [];
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  const chain = [src, makeFilter(ctx, 'highpass', preset.hp), makeFilter(ctx, 'lowpass', preset.lp)];
  const peakFilters = [];
  const defs = bandDefs(preset);
  if (defs) {
    defs.forEach((b, i) => {
      const f = makeFilter(ctx, 'peaking', b.f, b.q, gains[i] || 0);
      peakFilters.push(f);
      chain.push(f);
    });
  } else {
    for (const p of preset.peaks) {
      const f = makeFilter(ctx, 'peaking', p.f, p.q, p.gain);
      peakFilters.push(f);
      chain.push(f);
    }
  }
  const trim = ctx.createGain();
  trim.gain.value = preset.trim * (preset.id === 'custom' ? levelCorrection(ctx, preset, gains) : 1);
  const fade = ctx.createGain();
  fade.gain.value = startFade;
  chain.push(trim, fade);
  for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
  fade.connect(dest);
  return {
    src, fade, trim, peakFilters, nodes: chain, preset, stopAt,
    disconnect() { chain.forEach((n) => { try { n.disconnect(); } catch { /* already gone */ } }); },
  };
}

// Level trim for a preset with adjustable bands, found by rendering a few
// seconds offline, so a fitted mask plays at the same level as the others.
export async function computeTrim(createRenderContext, preset, gains, seconds = 3) {
  const ctx = createRenderContext(seconds);
  const buf = buildNoiseBuffer(ctx, preset.base, 4, mulberry32(11));
  const v = createVoice(ctx, { ...preset, trim: 1 }, buf, ctx.destination, { bandGains: gains });
  v.src.start(0);
  const out = await ctx.startRendering();
  const l = out.getChannelData(0);
  const r = out.getChannelData(1);
  const from = Math.floor(ctx.sampleRate * 0.5);
  let sum = 0;
  for (let i = from; i < l.length; i++) sum += l[i] * l[i] + r[i] * r[i];
  const rms = Math.sqrt(sum / (2 * (l.length - from)));
  return rms > 0 ? Math.min(8, TARGET_RMS / rms) : 1;
}

// Predicted response of a preset in dB (noise spectrum x filters), not normalized.
// `ctx` only supplies filter nodes; it never has to run.
function responseDb(ctx, preset, gainsDb, freqs) {
  const n = freqs.length;
  const total = new Float64Array(n);
  const mag = new Float32Array(n);
  const phase = new Float32Array(n);
  const filters = [makeFilter(ctx, 'highpass', preset.hp), makeFilter(ctx, 'lowpass', preset.lp)];
  const defs = bandDefs(preset);
  if (defs) {
    defs.forEach((b, i) => filters.push(makeFilter(ctx, 'peaking', b.f, b.q, (gainsDb && gainsDb[i]) || 0)));
  } else {
    preset.peaks.forEach((p) => filters.push(makeFilter(ctx, 'peaking', p.f, p.q, p.gain)));
  }
  for (const f of filters) {
    f.getFrequencyResponse(freqs, mag, phase);
    for (let i = 0; i < n; i++) total[i] += 20 * Math.log10(Math.max(mag[i], 1e-9));
  }
  const sr = ctx.sampleRate;
  const p = 1 / (1 + BROWN_LEAK);
  for (let i = 0; i < n; i++) {
    const f = freqs[i];
    if (preset.base === 'pink') total[i] += -10 * Math.log10(f / 1000);
    else if (preset.base === 'brown') {
      const w = (2 * Math.PI * f) / sr;
      total[i] += -10 * Math.log10(1 - 2 * p * Math.cos(w) + p * p);
    }
  }
  return total;
}

// Predicted response of a preset in dB, normalized so its peak is 0 dB.
export function maskResponse(ctx, preset, customGains, freqs) {
  const total = responseDb(ctx, preset, customGains, freqs);
  const n = freqs.length;
  let max = -Infinity;
  for (let i = 0; i < n; i++) if (total[i] > max) max = total[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = total[i] - max;
  return out;
}

// Gain that keeps a shaped mask as loud as the flat one, so the sliders change
// the shape and not the volume. Compares total power (area under the spectrum)
// with the gains applied against all gains at zero. Limited to -12..+6 dB.
export function levelCorrection(ctx, preset, gainsDb) {
  if (!gainsDb || gainsDb.every((g) => !g)) return 1;
  const n = 240;
  const freqs = new Float32Array(n);
  for (let i = 0; i < n; i++) freqs[i] = 20 * Math.pow(1000, i / (n - 1));
  const flat = responseDb(ctx, preset, null, freqs);
  const shaped = responseDb(ctx, preset, gainsDb, freqs);
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    a += Math.pow(10, flat[i] / 10) * freqs[i];
    b += Math.pow(10, shaped[i] / 10) * freqs[i];
  }
  return Math.min(2, Math.max(0.25, Math.sqrt(a / b)));
}

function equalPowerCurves(points = 64) {
  const up = new Float32Array(points);
  const down = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const t = i / (points - 1);
    up[i] = Math.sin((t * Math.PI) / 2);
    down[i] = Math.cos((t * Math.PI) / 2);
  }
  return { up, down };
}

export class MaskEngine {
  constructor({ createContext, rng = Math.random } = {}) {
    this.createContext = createContext;
    this.rng = rng;
    this.ctx = null;
    this.master = null;
    this.buffers = {};
    this.voice = null;
    this.playing = false;
    this.presetId = 'traffic';
    this.volume = 0.5;
    this.customGains = [0, 0, 0, 0, 0];
    this.measuredPreset = null; // fitted mask built from a measurement, or null
    this.measuredGains = [];
    this.measuredReady = null; // promise while a measured mask's trim is computing
    this.endAt = null; // audio-clock time the nap ends, or null
    this.endWall = null; // wall-clock ms for the countdown display
    this.fadeLen = 30;
    this.onChange = () => {};
  }

  setMeasured({ base, gains, trim }) {
    this.measuredPreset = { ...MEASURED_TEMPLATE, base, trim };
    this.measuredGains = gains.slice();
  }

  clearMeasured() {
    this.measuredPreset = null;
    this.measuredGains = [];
    this.measuredReady = null;
    if (this.presetId === 'measured') {
      this.presetId = 'traffic';
      if (this.playing) this._crossfadeTo(PRESET_BY_ID.traffic);
    }
  }

  getPreset(id) {
    return id === 'measured' ? this.measuredPreset : PRESET_BY_ID[id];
  }

  async ensureContext() {
    if (!this.ctx) {
      this.ctx = this.createContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      try { await this.ctx.resume(); } catch { /* offline contexts cannot resume */ }
    }
  }

  getBuffer(type) {
    if (!this.buffers[type]) this.buffers[type] = buildNoiseBuffer(this.ctx, type, 8, this.rng);
    return this.buffers[type];
  }

  _spawn(preset, startFade) {
    const voice = createVoice(this.ctx, preset, this.getBuffer(preset.base), this.master, {
      bandGains: preset.id === 'measured' ? this.measuredGains : this.customGains,
      stopAt: this.endAt,
      startFade,
    });
    voice.src.onended = () => {
      voice.disconnect();
      if (voice === this.voice && this.playing && this.endAt !== null && this.ctx.currentTime >= this.endAt - 0.5) {
        this.playing = false;
        this.endWall = null;
        this.onChange();
      }
    };
    voice.src.start(this.ctx.currentTime);
    if (this.endAt !== null) voice.src.stop(this.endAt + 0.1);
    return voice;
  }

  // Master level: volume, with the nap fade-out scheduled on the audio clock so
  // it still happens if the page's timers are throttled while the screen is off.
  _scheduleMaster(rampIn) {
    const g = this.master.gain;
    const t = this.ctx.currentTime;
    g.cancelScheduledValues(t);
    if (rampIn) {
      g.setValueAtTime(0, t);
      g.linearRampToValueAtTime(this.volume, t + 2);
    } else {
      g.setTargetAtTime(this.volume, t, 0.05);
    }
    if (this.endAt !== null) {
      const fadeStart = Math.max(t + 2.1, this.endAt - this.fadeLen);
      g.setValueAtTime(this.volume, fadeStart);
      g.linearRampToValueAtTime(0, this.endAt);
    }
  }

  async start(presetId, { volume, minutes } = {}) {
    await this.ensureContext();
    try {
      if (typeof navigator !== 'undefined' && navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch { /* not supported */ }
    if (presetId) this.presetId = presetId;
    if (this.measuredReady) await this.measuredReady;
    if (!this.getPreset(this.presetId)) this.presetId = 'traffic';
    if (typeof volume === 'number') this.volume = volume;
    this._setEnd(minutes);
    if (this.playing) return;
    const preset = this.getPreset(this.presetId);
    this.voice = this._spawn(preset, 1);
    this.playing = true;
    this._scheduleMaster(true);
    this.onChange();
  }

  _setEnd(minutes) {
    if (minutes) {
      this.endAt = this.ctx.currentTime + minutes * 60;
      this.endWall = Date.now() + minutes * 60000;
      this.fadeLen = Math.min(30, minutes * 30);
    } else {
      this.endAt = null;
      this.endWall = null;
    }
  }

  _crossfadeTo(preset, seconds = 1.2) {
    const t = this.ctx.currentTime;
    const { up, down } = equalPowerCurves();
    const old = this.voice;
    const next = this._spawn(preset, 0);
    next.fade.gain.setValueCurveAtTime(up, t, seconds);
    if (old) {
      old.fade.gain.setValueAtTime(1, t);
      old.fade.gain.setValueCurveAtTime(down, t, seconds);
      try { old.src.stop(t + seconds + 0.05); } catch { /* already stopped */ }
    }
    this.voice = next;
  }

  switchPreset(presetId) {
    this.presetId = presetId;
    if (!this.playing) return;
    this._crossfadeTo(this.getPreset(presetId));
    this.onChange();
  }

  setVolume(v) {
    this.volume = v;
    if (this.playing) this._scheduleMaster(false);
  }

  // Change the nap length while playing: the end time is fixed when a source is
  // created, so crossfade into a fresh source that carries the new end time.
  setTimer(minutes) {
    if (!this.playing) return;
    this._setEnd(minutes);
    this._scheduleMaster(false);
    this._crossfadeTo(this.getPreset(this.presetId), 0.3);
    this.onChange();
  }

  setCustomGain(i, dB) {
    this.customGains[i] = dB;
    if (this.playing && this.presetId === 'custom' && this.voice) {
      const f = this.voice.peakFilters[i];
      const t = this.ctx.currentTime;
      if (f) f.gain.setTargetAtTime(dB, t, 0.05);
      const preset = this.getPreset('custom');
      this.voice.trim.gain.setTargetAtTime(preset.trim * levelCorrection(this.ctx, preset, this.customGains), t, 0.05);
    }
  }

  remainingSeconds() {
    if (!this.playing || this.endWall === null) return null;
    return Math.max(0, Math.round((this.endWall - Date.now()) / 1000));
  }

  stop() {
    if (!this.ctx || !this.playing) return;
    const t = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(0, t, 0.2);
    const v = this.voice;
    try { v.src.stop(t + 1.2); } catch { /* already stopped */ }
    this.playing = false;
    this.endAt = null;
    this.endWall = null;
    this.onChange();
    setTimeout(() => {
      if (!this.playing && this.ctx && typeof this.ctx.suspend === 'function') this.ctx.suspend().catch(() => {});
    }, 1500);
  }
}
