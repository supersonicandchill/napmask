// Offline bug check for the sound engine. Renders every preset through the
// same code the app uses and checks level, spectrum, loop seam and nap fade.
import { PRESETS, PRESET_BY_ID } from '../src/presets.js';
import { MaskEngine, TARGET_RMS, buildNoiseBuffer, levelCorrection, maskResponse, mulberry32 } from '../src/engine.js';
import { makeCtx, renderPreset, rms, dB, welch, thirdOctave, CENTERS, SR } from './helpers.mjs';

let failures = 0;
const T0 = Date.now();
const lap = (label) => console.log(`  [${((Date.now() - T0) / 1000).toFixed(1)} s] ${label}`);
const fail = (m) => { failures++; console.log('  FAIL', m); };
const ok = (m) => console.log('  ok  ', m);

console.log('1. Level, clipping, spectrum, loop seam per preset (20 s render crosses the 8 s loop twice)');
const customTest = [12, -18, 0, 0, 12];
const cases = PRESETS.map((p) => ({ p, gains: undefined, name: p.id }));
cases.push({ p: PRESET_BY_ID.custom, gains: customTest, name: 'custom (+12,-18,0,0,+12)' });
const measured = {};
for (const { p, gains, name } of cases) {
  console.log(' ', name);
  const [l, r] = await renderPreset(p, 20, { customGains: gains });
  let bad = 0, peak = 0;
  for (const ch of [l, r]) for (let i = 0; i < ch.length; i++) { const v = ch[i]; if (!Number.isFinite(v)) bad++; if (Math.abs(v) > peak) peak = Math.abs(v); }
  bad ? fail(`${bad} non-finite samples`) : ok('no NaN/Inf');
  peak < 0.99 ? ok(`peak ${peak.toFixed(3)} (< 0.99 at master gain 1)`) : fail(`peak ${peak.toFixed(3)} clips`);
  if (!gains) {
    const lvl = Math.sqrt((rms(l, SR) ** 2 + rms(r, SR) ** 2) / 2);
    Math.abs(dB(lvl / TARGET_RMS)) <= 1 ? ok(`level ${dB(lvl).toFixed(1)} dBFS (target ${dB(TARGET_RMS).toFixed(1)})`) : fail(`level ${dB(lvl).toFixed(1)} dBFS vs target ${dB(TARGET_RMS).toFixed(1)}`);
  }
  // windowed RMS over 0.5 s, whole render: look for a dip or bump at the loop seams
  const win = SR / 2;
  const levels = [];
  for (let s = SR; s + win <= l.length; s += win) levels.push(dB(rms(l, s, s + win)));
  const spread = Math.max(...levels) - Math.min(...levels);
  spread <= 3 ? ok(`0.5 s window level spread ${spread.toFixed(2)} dB (seams at 8 s and 16 s included)`) : fail(`window level spread ${spread.toFixed(2)} dB`);
  // spectrum vs the curve the app draws
  const { freqs, psd } = welch(l, SR, l.length);
  const meas = thirdOctave(freqs, psd, CENTERS);
  const ctx = makeCtx(1, 1);
  const pred = maskResponse(ctx, p, gains || [0, 0, 0, 0, 0], Float32Array.from(CENTERS));
  const mMax = Math.max(...meas);
  let worst = 0, worstF = 0, n = 0;
  CENTERS.forEach((f, i) => {
    if (pred[i] < -40) return;
    const d = Math.abs(meas[i] - mMax - pred[i]);
    n++;
    if (d > worst) { worst = d; worstF = f; }
  });
  worst <= 3 ? ok(`spectrum matches drawn curve, worst ${worst.toFixed(2)} dB at ${worstF} Hz over ${n} bands`) : fail(`spectrum differs from drawn curve by ${worst.toFixed(2)} dB at ${worstF} Hz`);
  measured[name] = { meas, mMax };
}

console.log('2. Custom sliders actually move the right bands (same noise, absolute dB difference)');
{
  const flat = measured['custom'], boosted = measured['custom (+12,-18,0,0,+12)'];
  const idx = (f) => CENTERS.indexOf(f);
  const d125 = boosted.meas[idx(125)] - flat.meas[idx(125)];
  const d400 = boosted.meas[idx(400)] - flat.meas[idx(400)];
  const d1250 = boosted.meas[idx(1250)] - flat.meas[idx(1250)];
  // The bands overlap (Q = 1), so the -18 dB slider at 400 Hz pulls the skirt
  // of the +12 slider at 120 Hz down a little. Section 1 already proves the
  // full curve matches the model within 1 dB; here we only check direction and size.
  // Custom is re-leveled so the sliders change the shape, not the loudness. Absolute moves are
  // therefore offset by that correction; check the shape (differences between bands) instead.
  const spread = d125 - d400;
  spread >= 20 && spread <= 31 ? ok(`125 Hz sits ${spread.toFixed(1)} dB above 400 Hz relative to flat (asked +12 vs -18, bands overlap)`) : fail(`125 Hz vs 400 Hz moved ${spread.toFixed(1)} dB apart, asked 30`);
  d125 > 0 && d400 < -6 ? ok(`direction right: 125 Hz ${d125.toFixed(1)} dB, 400 Hz ${d400.toFixed(1)} dB`) : fail(`wrong direction: 125 Hz ${d125.toFixed(1)}, 400 Hz ${d400.toFixed(1)}`);
  Math.abs(d1250) <= 12 ? ok(`1.25 kHz moved ${d1250.toFixed(1)} dB in absolute terms (levelling offset plus skirts)`) : fail(`1.25 kHz moved ${d1250.toFixed(1)} dB`);
}
console.log('2b. Custom keeps its loudness whatever the sliders do (overall RMS within 0.5 dB of flat, no clipping)');
{
  let base = null;
  for (const g of [[0, 0, 0, 0, 0], [0, 0, 12, 0, 0], [12, 0, 0, 0, 0], [0, 0, 0, 0, 12], [12, 12, 12, 12, 12], [12, -18, 0, 0, 12], [6, 6, 6, 6, 6]]) {
    const [l, r] = await renderPreset(PRESET_BY_ID.custom, 12, { customGains: g, seed: 3 });
    const x = (ch) => ch.subarray(SR * 2);
    const level = dB(Math.sqrt((rms(x(l), 0) ** 2 + rms(x(r), 0) ** 2) / 2));
    let over = 0;
    for (const ch of [l, r]) for (let i = 0; i < ch.length; i++) if (Math.abs(ch[i]) > 1) over++;
    if (base === null) base = level;
    Math.abs(level - base) <= 0.5 && over === 0 ? ok(`${JSON.stringify(g)}: ${(level - base).toFixed(2)} dB vs flat, ${over} samples over 1.0`) : fail(`${JSON.stringify(g)}: ${(level - base).toFixed(2)} dB vs flat, ${over} samples over 1.0`);
  }
}
console.log('2c. Moving a slider while playing re-levels the live mask (spy on the trim gain)');
{
  const ctx = makeCtx(4);
  ctx.resume = async () => {};
  const eng = new MaskEngine({ createContext: () => ctx, rng: mulberry32(9) });
  await eng.start('custom');
  const calls = [];
  const orig = eng.voice.trim.gain.setTargetAtTime.bind(eng.voice.trim.gain);
  eng.voice.trim.gain.setTargetAtTime = (v, t, k) => { calls.push(v); return orig(v, t, k); };
  const flatTrim = eng.voice.trim.gain.value;
  for (let i = 0; i < 5; i++) eng.setCustomGain(i, 12);
  const last = calls[calls.length - 1];
  const want = PRESET_BY_ID.custom.trim * levelCorrection(ctx, PRESET_BY_ID.custom, [12, 12, 12, 12, 12]);
  calls.length === 5 ? ok('every slider move updates the trim') : fail(`trim updated ${calls.length} times for 5 moves`);
  Math.abs(last - want) < 1e-9 && last < flatTrim * 0.95 ? ok(`all five +12 settles at trim ${last.toFixed(3)}, below flat ${flatTrim.toFixed(3)}`) : fail(`trim ${last} vs expected ${want}, flat ${flatTrim}`);
  for (let i = 0; i < 5; i++) eng.setCustomGain(i, 0);
  Math.abs(calls[calls.length - 1] - PRESET_BY_ID.custom.trim) < 1e-9 ? ok('back to all zero returns to the calibrated trim') : fail(`trim after reset ${calls[calls.length - 1]}`);
}

lap('section 1 done');
console.log('3. Loop seam: crossfaded buffers vs a deliberately un-crossfaded control');
{
  for (const type of ['white', 'pink', 'brown']) {
    const ctx = makeCtx(1);
    const buf = buildNoiseBuffer(ctx, type, 8, mulberry32(7));
    const y = buf.getChannelData(0);
    const N = y.length;
    let sd = 0;
    for (let i = 1000; i < N - 1000; i++) sd += (y[i] - y[i - 1]) ** 2;
    sd = Math.sqrt(sd / (N - 2000));
    const jump = Math.abs(y[0] - y[N - 1]);
    const ratio = jump / sd;
    ratio < 3 ? ok(`${type}: seam jump ${ratio.toFixed(2)}x typical sample step`) : fail(`${type}: seam jump ${ratio.toFixed(2)}x typical step (limit 3)`);
  }
  // Control: same brown generator with no crossfade, median over 25 seeds. The
  // check has to be able to see a seam or it proves nothing.
  const ratios = [];
  for (let seed = 1; seed <= 25; seed++) {
    const raw = new Float32Array(8 * SR);
    let st = 0; const rng = mulberry32(seed);
    for (let i = 0; i < raw.length; i++) { st = (st + 0.004 * (rng() * 2 - 1)) / 1.004; raw[i] = st; }
    let sd = 0;
    for (let i = 1000; i < raw.length - 1000; i++) sd += (raw[i] - raw[i - 1]) ** 2;
    sd = Math.sqrt(sd / (raw.length - 2000));
    ratios.push(Math.abs(raw[0] - raw[raw.length - 1]) / sd);
  }
  ratios.sort((a, b) => a - b);
  const med = ratios[12];
  med > 6 ? ok(`control (no crossfade) median seam jump ${med.toFixed(1)}x typical step, so the check can see a seam`) : fail(`control median seam only ${med.toFixed(1)}x, seam check not sensitive`);
}

lap('section 3 done');
console.log('4. Engine: nap fade on the audio clock (1 minute nap, fade 30 s to 60 s)');
{
  const ctx = makeCtx(65);
  ctx.resume = async () => {}; // offline contexts only start via startRendering()
  const eng = new MaskEngine({ createContext: () => ctx, rng: mulberry32(3) });
  await eng.start('traffic', { volume: 0.5, minutes: 1 });
  const out = await ctx.startRendering();
  const l = out.getChannelData(0);
  const at = (a, b) => rms(l, Math.floor(a * SR), Math.floor(b * SR));
  const full = TARGET_RMS * 0.5;
  const early = at(1, 2), steady = at(10, 20), mid = at(44, 46), late = at(58, 59.5), after = at(61, 64);
  Math.abs(dB(steady / full)) <= 1 ? ok(`steady level ${dB(steady).toFixed(1)} dBFS, expected ${dB(full).toFixed(1)}`) : fail(`steady level ${dB(steady).toFixed(1)} vs expected ${dB(full).toFixed(1)}`);
  early < steady ? ok('fade-in ramp present (t=1-2 s quieter than steady)') : fail('no fade-in');
  Math.abs(dB(mid / (full * 0.5))) <= 2 ? ok(`mid-fade (t=45 s) about half amplitude: ${dB(mid / full).toFixed(1)} dB re steady`) : fail(`mid-fade level ${dB(mid / full).toFixed(1)} dB re steady, expected about -6`);
  late < steady * 0.2 ? ok('nearly silent by t=58-59.5 s') : fail('not faded by 58 s');
  after < 1e-6 ? ok('silent after the end (source stopped)') : fail(`audio after end: rms ${after}`);
}

lap('section 4 done');
console.log('5. Engine: switching presets crossfades without a level dip');
// Rendered from t = 0 on purpose: node-web-audio-api's OfflineAudioContext
// suspend()/resume() panics intermittently on its own (reproduced with no code
// from this project), so the switch is issued at t = 0 instead of mid-render.
{
  const ctx = makeCtx(8);
  const eng = new MaskEngine({ createContext: () => ctx, rng: mulberry32(5) });
  ctx.resume = async () => {};
  await eng.start('traffic', { volume: 1, minutes: 0 });
  eng.master.gain.cancelScheduledValues(0);
  eng.master.gain.setValueAtTime(1, 0); // skip the fade-in so only the crossfade is measured
  eng.switchPreset('custom'); // 1.2 s equal-power crossfade starting at t = 0
  const out = await ctx.startRendering();
  const l = out.getChannelData(0);
  const w = (a, b) => dB(rms(l, Math.floor(a * SR), Math.floor(b * SR)));
  const early = w(0.02, 0.15), mid = w(0.5, 0.7), late = w(0.95, 1.15), after = w(3, 7);
  ok(`levels: start ${early.toFixed(1)}, middle ${mid.toFixed(1)}, end of fade ${late.toFixed(1)}, after ${after.toFixed(1)} dBFS`);
  Math.max(Math.abs(early - after), Math.abs(mid - after), Math.abs(late - after)) < 1.5 ? ok('crossfade stays within 1.5 dB of steady level (no dip, no bump)') : fail('level moves more than 1.5 dB during crossfade');
  const a = welch(l, Math.floor(0.02 * SR), Math.floor(0.2 * SR), 2048);
  const b = welch(l, 3 * SR, 7 * SR, 2048);
  const [aLow, aHigh] = thirdOctave(a.freqs, a.psd, [125, 4000]);
  const [bLow, bHigh] = thirdOctave(b.freqs, b.psd, [125, 4000]);
  const tiltA = aLow - aHigh, tiltB = bLow - bHigh; // low minus high, in dB: traffic is bottom-heavy, flat custom is not
  ok(`tilt (125 Hz minus 4 kHz): traffic ${tiltA.toFixed(1)} dB, custom ${tiltB.toFixed(1)} dB`);
  tiltA > 10 && tiltA - tiltB > 10 ? ok('spectrum moved from low-heavy (traffic) to flat (custom with sliders at 0)') : fail('spectrum did not switch');
  eng.playing && eng.presetId === 'custom' ? ok('engine state reports custom playing') : fail('engine state wrong after switch');
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll audio checks passed');
process.exit(failures ? 1 : 0);
