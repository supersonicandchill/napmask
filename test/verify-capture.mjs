// Bug check for the one-time listening feature: band accumulation, mask fitting,
// capture lifecycle (mocked microphone), and privacy properties.
import { FIXTURE_NOISES } from './noise-fixtures.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { PRESETS } from '../src/presets.js';
import { MEASURED_TEMPLATE } from '../src/presets.js';
import { createVoice, buildNoiseBuffer, mulberry32 } from '../src/engine.js';
import { SpectrumAccumulator, Capture, openMicSource, fitMask, ANALYSIS_CENTERS, FFT_SIZE } from '../src/analyzer.js';
import { makeCtx, renderPreset, welch, thirdOctave, CENTERS, framesFromSignal, SR } from './helpers.mjs';

let failures = 0;
const fail = (m) => { failures++; console.log('  FAIL', m); };
const ok = (m) => console.log('  ok  ', m);
const check = (c, m) => (c ? ok(m) : fail(m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Timers can stall for a moment right after heavy native audio renders (seen: 1 tick in
// 200 ms), so lifecycle checks wait for a condition instead of a fixed delay.
const waitFor = async (cond, ms = 5000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await sleep(5); return cond(); };
const norm = (a) => { const m = Math.max(...a); return a.map((v) => v - m); };

console.log('1. Accumulator reproduces the true spectrum of each noise');
const noises = {};
for (const id of ['traffic', 'voices', 'hum', 'drip', 'birds', 'thumps', 'knock', 'general']) {
  const p = [...PRESETS, ...FIXTURE_NOISES].find((q) => q.id === id);
  const [l] = await renderPreset(p, 14, { seed: 21 });
  const sig = l.subarray(SR); // drop the first second
  const acc = new SpectrumAccumulator(SR, FFT_SIZE);
  for (const f of framesFromSignal(sig)) acc.addFrame(f);
  const prof = acc.profile();
  const { freqs, psd } = welch(sig, 0, sig.length);
  const truth = thirdOctave(freqs, psd, ANALYSIS_CENTERS);
  const a = norm(prof.db), t = norm(truth);
  let worst = 0, n = 0;
  ANALYSIS_CENTERS.forEach((f, k) => { if (t[k] > -35) { n++; worst = Math.max(worst, Math.abs(a[k] - t[k])); } });
  check(worst <= 1.5 && prof.mode === 'steady', `${id}: ${prof.frames} frames, mode ${prof.mode}, shape within ${worst.toFixed(2)} dB of the true spectrum over ${n} bands`);
  noises[id] = { sig, prof, truth: t };
}

console.log('2. Bursts are detected and followed; steady noise is not filtered');
{
  const acc = new SpectrumAccumulator(SR, FFT_SIZE);
  const quiet = new Float32Array(FFT_SIZE / 2).fill(-90);
  const loud = new Float32Array(FFT_SIZE / 2).fill(-90);
  const bin = Math.round(2000 / (SR / FFT_SIZE));
  for (let k = bin - 6; k <= bin + 6; k++) loud[k] = -20;
  for (let i = 0; i < 7; i++) acc.addFrame(quiet);
  for (let i = 0; i < 3; i++) acc.addFrame(loud);
  const prof = acc.profile();
  const k2 = ANALYSIS_CENTERS.indexOf(2000);
  check(prof.mode === 'bursts' && prof.eventFrames === 3 && prof.db[k2] > -30 && acc.average()[k2] < prof.db[k2] - 3, `hand-built frames: mode ${prof.mode}, 2 kHz ${prof.db[k2].toFixed(1)} dB vs plain average ${acc.average()[k2].toFixed(1)} dB`);

  // Realistic burst scenario: steady low rumble plus loud broadband bursts every 2.5 s
  const rng = mulberry32(77);
  const tr = noises.traffic.sig, bd = noises.birds.sig;
  check(tr.some((v) => Math.abs(v) > 0.01) && bd.some((v) => Math.abs(v) > 0.01), 'retained test signals are intact (not reclaimed memory)');
  const len = 20 * SR;
  const mix = new Float32Array(len);
  for (let i = 0; i < len; i++) mix[i] = tr[i % tr.length] * 0.9;
  for (let t = 1.0; t < 19; t += 2.5) { // 0.5 s burst
    for (let i = 0; i < 0.5 * SR; i++) { const j = Math.floor(t * SR) + i; mix[j] += bd[(j) % bd.length] * 4; }
  }
  const acc2 = new SpectrumAccumulator(SR, FFT_SIZE);
  for (const f of framesFromSignal(mix)) acc2.addFrame(f);
  const p2 = acc2.profile();
  const rel = (db) => db[ANALYSIS_CENTERS.indexOf(4000)] - db[ANALYSIS_CENTERS.indexOf(125)];
  check(p2.mode === 'bursts' && rel(p2.db) > rel(acc2.average()) + 3, `rumble plus bursts: mode ${p2.mode} (${p2.eventFrames} of ${p2.frames} frames); 4 kHz vs 125 Hz is ${rel(p2.db).toFixed(1)} dB in the profile vs ${rel(acc2.average()).toFixed(1)} dB in the plain average`);

  const empty = new SpectrumAccumulator(SR, FFT_SIZE);
  check(empty.profile() === null, 'empty accumulator returns no profile');
  empty.addFrame(new Float32Array(FFT_SIZE / 2).fill(-Infinity));
  check(empty.profile().db.every(Number.isFinite), 'digital silence (-Infinity bins) gives finite numbers');
}

console.log('3. Fitted mask follows each measured noise (rendered through the real voice code)');
const mctx = makeCtx(1, 1);
for (const [id, { sig, prof, truth }] of Object.entries(noises)) {
  const fit = fitMask(mctx, prof);
  const ctx = makeCtx(14);
  const buf = buildNoiseBuffer(ctx, fit.base, 8, mulberry32(33));
  const v = createVoice(ctx, { ...MEASURED_TEMPLATE, base: fit.base, trim: 1 }, buf, ctx.destination, { bandGains: fit.gains });
  v.src.start(0);
  const out = (await ctx.startRendering()).getChannelData(0).subarray(SR);
  const { freqs, psd } = welch(out, 0, out.length);
  const got = norm(thirdOctave(freqs, psd, ANALYSIS_CENTERS));
  let se = 0, n = 0, worst = 0, worstF = 0, under = 0;
  ANALYSIS_CENTERS.forEach((f, k) => {
    if (f < 100 || truth[k] <= -35) return;
    n++;
  });
  // align levels over the live bands, then compare shape
  let off = 0;
  ANALYSIS_CENTERS.forEach((f, k) => { if (f >= 100 && truth[k] > -35) off += truth[k] - got[k]; });
  off /= n;
  ANALYSIS_CENTERS.forEach((f, k) => {
    if (f < 100 || truth[k] <= -35) return;
    const d = got[k] + off - truth[k];
    se += d * d;
    if (Math.abs(d) > worst) { worst = Math.abs(d); worstF = f; }
    if (d < -6) under++;
  });
  const rmse = Math.sqrt(se / n);
  check(rmse <= 4 && under === 0, `${id}: base ${fit.base}, rendered mask within ${rmse.toFixed(2)} dB RMS of the noise (worst ${worst.toFixed(1)} dB at ${worstF} Hz, ${under} bands >6 dB under)`);
}

console.log('4. Phone-mic low-end roll-off is not trusted (held at the 100 Hz level)');
{
  const sig = noises.traffic.sig;
  const mk = (att) => { const a = new SpectrumAccumulator(SR, FFT_SIZE); for (const f of framesFromSignal(sig, 8192, 4800, 90, att)) a.addFrame(f); return fitMask(mctx, a.profile()); };
  const clean = mk(0), rolled = mk(30);
  const maxGainDiff = Math.max(...clean.gains.map((g, i) => Math.abs(g - rolled.gains[i])));
  check(clean.base === rolled.base && maxGainDiff < 1.5, `30 dB mic roll-off below 90 Hz changes the fitted gains by at most ${maxGainDiff.toFixed(2)} dB`);
}

console.log('5. Capture lifecycle with a mocked microphone');
const mkSource = (rms = 0.05) => {
  const db = new Float32Array(FFT_SIZE / 2).fill(-70);
  const s = { sampleRate: SR, fftSize: FFT_SIZE, closed: 0, reads: 0, read() { s.reads++; return { db, rms }; }, close() { s.closed++; } };
  return s;
};
{
  const src = mkSource();
  const done = [];
  const c = new Capture({ openSource: async () => src, frameMs: 5, minSeconds: 0.05, maxSeconds: 5, onDone: (r) => done.push(r) });
  await c.start();
  await waitFor(() => c.acc.count >= 10 && c.elapsed >= 0.06);
  const r = c.finish();
  check(r.ok && r.profile?.fc.length === ANALYSIS_CENTERS.length && src.closed === 1 && c.timer === null && c.state === 'done', `normal stop: ok=${r.ok} reason=${r.reason} seconds=${r.seconds} frames=${r.profile?.frames} ticks=${c.acc.count} closed=${src.closed} timer=${c.timer} state=${c.state}`);
  check(c.finish() === r && done.length === 1 && src.closed === 1, 'finishing twice returns the same result and releases once');
}
{
  const src = mkSource();
  const c = new Capture({ openSource: async () => src, frameMs: 5, minSeconds: 0.5, maxSeconds: 5 });
  await c.start();
  const r = c.finish();
  check(!r.ok && r.reason === 'too_short' && src.closed === 1, 'stopping before the minimum gives too_short and still releases the microphone');
}
{
  const src = mkSource(0.0001);
  const c = new Capture({ openSource: async () => src, frameMs: 5, minSeconds: 0.03, maxSeconds: 5 });
  await c.start();
  await waitFor(() => c.acc.count >= 5 && c.elapsed >= 0.04);
  const r = c.finish();
  check(!r.ok && r.reason === 'too_quiet', 'near-silence gives too_quiet');
}
{
  let err = null;
  const c = new Capture({ openSource: async () => { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e; } });
  try { await c.start(); } catch (e) { err = e; }
  check(err && err.name === 'NotAllowedError' && c.state === 'idle' && c.timer === null, 'permission denied surfaces as NotAllowedError and nothing keeps running');
}
{
  const src = mkSource();
  const done = [];
  const c = new Capture({ openSource: async () => src, frameMs: 5, minSeconds: 0.03, maxSeconds: 0.12, onDone: (r) => done.push(r) });
  await c.start();
  await waitFor(() => done.length >= 1);
  await sleep(40);
  check(done.length === 1 && done[0].ok && src.closed === 1 && c.state === 'done', 'cap reached: stops itself, reports once, releases the microphone');
}
{
  const src = mkSource();
  const done = [];
  const c = new Capture({ openSource: async () => src, frameMs: 5, onDone: (r) => done.push(r) });
  await c.start();
  await waitFor(() => src.reads >= 2);
  c.cancel();
  const reads = src.reads;
  await sleep(40);
  check(src.closed === 1 && done.length === 0 && src.reads === reads && c.result.reason === 'cancelled', 'cancel releases the microphone, stops reading, and reports nothing');
}

console.log('6. openMicSource asks for unprocessed audio and cleans up');
{
  const calls = { constraints: null, trackStops: 0, ctxClosed: 0, connects: [], destinationTouched: false };
  const track = { stop() { calls.trackStops++; } };
  const stream = { getTracks: () => [track, track] };
  const mediaDevices = { getUserMedia: async (c) => { calls.constraints = c; return stream; } };
  const an = { _fft: 0, smoothingTimeConstant: 1, set fftSize(v) { this._fft = v; }, get fftSize() { return this._fft; }, get frequencyBinCount() { return this._fft / 2; },
    getFloatFrequencyData(a) { a.fill(-60); }, getFloatTimeDomainData(a) { a.fill(0.01); } };
  const mkCtx = () => ({ sampleRate: SR, state: 'running', get destination() { calls.destinationTouched = true; return {}; },
    createMediaStreamSource: () => ({ connect(n) { calls.connects.push(n); }, disconnect() {} }), createAnalyser: () => an, close: async () => { calls.ctxClosed++; } });
  const s = await openMicSource({ mediaDevices, createContext: mkCtx });
  check(JSON.stringify(calls.constraints) === JSON.stringify({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }), 'voice processing (echo cancel, noise suppression, auto gain) is switched off');
  check(an.fftSize === FFT_SIZE && an.smoothingTimeConstant === 0 && s.fftSize === FFT_SIZE, `analyser: fftSize ${an.fftSize}, smoothing ${an.smoothingTimeConstant}`);
  const fr = s.read();
  check(fr.db.length === FFT_SIZE / 2 && Math.abs(fr.rms - 0.01) < 1e-6, 'read() returns bin dB values and an RMS level');
  check(calls.connects.length === 1 && calls.connects[0] === an && !calls.destinationTouched, 'microphone feeds the analyser only, never the speaker');
  s.close();
  check(calls.trackStops === 2 && calls.ctxClosed === 1, 'close() stops every track and closes the audio context');

  const calls2 = { stops: 0 };
  const md2 = { getUserMedia: async () => ({ getTracks: () => [{ stop() { calls2.stops++; } }] }) };
  let err = null;
  try { await openMicSource({ mediaDevices: md2, createContext: () => { throw new Error('no audio'); } }); } catch (e) { err = e; }
  check(err && calls2.stops === 1, 'if the audio context fails to start, the microphone is released and the error is raised');
  let e3 = null;
  try { await openMicSource({ mediaDevices: null }); } catch (e) { e3 = e; }
  check(e3 && e3.name === 'NotSupportedError', 'no microphone API gives NotSupportedError');
}

console.log('7. Privacy: only band powers are kept; nothing is sent anywhere');
{
  const src = mkSource();
  const c = new Capture({ openSource: async () => src, frameMs: 5, minSeconds: 0.03, maxSeconds: 5 });
  await c.start(); await waitFor(() => c.acc.count >= 4 && c.elapsed >= 0.04); c.finish();
  const big = [];
  const seen = new Set();
  const walk = (o, path) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return;
    seen.add(o);
    if (ArrayBuffer.isView(o) && o.length > ANALYSIS_CENTERS.length) big.push(`${path}[${o.length}]`);
    for (const k of Object.keys(o)) walk(o[k], `${path}.${k}`);
  };
  walk(c, 'capture');
  check(big.length === 0 && c.source === null, `no raw audio or analyser frames retained (${big.join(', ') || 'none found'}); source released`);
  const files = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'));
  const hits = [];
  for (const f of files) {
    const t = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    for (const w of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'MediaRecorder']) if (t.includes(w)) hits.push(`${f}: ${w}`);
  }
  check(hits.length === 0, `no network or recording APIs anywhere in src/ (${hits.join(', ') || 'checked ' + files.join(', ')})`);
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll capture checks passed');
process.exit(failures ? 1 : 0);
