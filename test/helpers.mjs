import { OfflineAudioContext } from 'node-web-audio-api';
import { buildNoiseBuffer, createVoice, mulberry32 } from '../src/engine.js';

export const SR = 48000;

export function makeCtx(seconds, channels = 2) {
  return new OfflineAudioContext(channels, Math.floor(seconds * SR), SR);
}

// Render one preset through the same createVoice() the app uses.
export async function renderPreset(preset, seconds, { customGains, seed = 1 } = {}) {
  const ctx = makeCtx(seconds);
  const buf = buildNoiseBuffer(ctx, preset.base, 8, mulberry32(seed));
  const v = createVoice(ctx, preset, buf, ctx.destination, { customGains });
  v.src.start(0);
  const out = await ctx.startRendering();
  // Copy out of the audio library's buffer: views into it can be reclaimed later
  // and read back as garbage, which made retained signals nondeterministic.
  return [out.getChannelData(0).slice(), out.getChannelData(1).slice()];
}

export function rms(x, a = 0, b = x.length) {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / (b - a));
}

export const dB = (r) => 20 * Math.log10(r);

export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

// Welch power spectral density, returns {freqs, psd}
export function welch(x, start = 0, end = x.length, nfft = 16384) {
  const hann = new Float64Array(nfft);
  let wsum = 0;
  for (let i = 0; i < nfft; i++) { hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nfft - 1)); wsum += hann[i] * hann[i]; }
  const psd = new Float64Array(nfft / 2 + 1);
  let count = 0;
  for (let s = start; s + nfft <= end; s += nfft / 2) {
    const re = new Float64Array(nfft), im = new Float64Array(nfft);
    for (let i = 0; i < nfft; i++) re[i] = x[s + i] * hann[i];
    fft(re, im);
    for (let k = 0; k <= nfft / 2; k++) psd[k] += (re[k] * re[k] + im[k] * im[k]) / wsum;
    count++;
  }
  const freqs = new Float64Array(nfft / 2 + 1);
  for (let k = 0; k <= nfft / 2; k++) { psd[k] /= count; freqs[k] = (k * SR) / nfft; }
  return { freqs, psd };
}

// Mean power spectral DENSITY in one-third-octave bands, in dB, centered on
// `centers`. Density (not band power) is what the app's curve shows: pink noise
// falls 3 dB per octave in density but is flat in per-octave band power.
export function thirdOctave(freqs, psd, centers) {
  const r = Math.pow(2, 1 / 6);
  return centers.map((fc) => {
    let p = 0, n = 0;
    for (let k = 1; k < freqs.length; k++) if (freqs[k] >= fc / r && freqs[k] < fc * r) { p += psd[k]; n++; }
    return 10 * Math.log10(Math.max(p / Math.max(n, 1), 1e-30));
  });
}

export const CENTERS = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000];

// Analyser-style frames from a signal: Hann-windowed FFT, one dB value per bin,
// like AnalyserNode.getFloatFrequencyData with smoothing off.
export function framesFromSignal(x, nfft = 8192, hop = 4800, attenuateBelowHz = 0, attenuateDb = 0) {
  const hann = new Float64Array(nfft);
  for (let i = 0; i < nfft; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nfft - 1));
  const frames = [];
  for (let s = 0; s + nfft <= x.length; s += hop) {
    const re = new Float64Array(nfft), im = new Float64Array(nfft);
    for (let i = 0; i < nfft; i++) re[i] = x[s + i] * hann[i];
    fft(re, im);
    const db = new Float32Array(nfft / 2);
    for (let k = 0; k < nfft / 2; k++) {
      const m = Math.hypot(re[k], im[k]) / nfft;
      let v = m > 0 ? 20 * Math.log10(m) : -Infinity;
      if (attenuateBelowHz && (k * SR) / nfft < attenuateBelowHz) v -= attenuateDb;
      db[k] = v;
    }
    frames.push(db);
  }
  return frames;
}
