import { PRESETS, PRESET_BY_ID, CUSTOM_BANDS, MEASURED_TEMPLATE } from './presets.js';
import { MaskEngine, maskResponse, computeTrim } from './engine.js';
import { Capture, openMicSource, fitMask, ANALYSIS_CENTERS } from './analyzer.js';
import { createPurchases } from './purchases.js';
import { openAppSettings } from './settings.js';

const STORE_KEY = 'napmask.v1';
const TIMERS = [10, 20, 30, 45, 60, 90, 0];

export function fmtHz(f) {
  if (f < 1000) return `${f} Hz`;
  const k = f / 1000;
  return `${Number.isInteger(k) ? k : k.toFixed(1)} kHz`;
}

function fmtClock(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function loadState(storage) {
  const def = { presetId: 'traffic', minutes: 20, volume: 0.5, customGains: [0, 0, 0, 0, 0], measured: null };
  try {
    const raw = storage && storage.getItem(STORE_KEY);
    if (!raw) return def;
    const s = JSON.parse(raw);
    const m = s.measured;
    const nums = (a, n) => Array.isArray(a) && a.length === n && a.every((v) => typeof v === 'number' && Number.isFinite(v));
    const measured = m && nums(m.fc, ANALYSIS_CENTERS.length) && nums(m.db, ANALYSIS_CENTERS.length) && nums(m.gains, MEASURED_TEMPLATE.bands.length) && ['white', 'pink', 'brown'].includes(m.base)
      ? { fc: m.fc, db: m.db, gains: m.gains, base: m.base, seconds: Number(m.seconds) || 0, mode: m.mode === 'bursts' ? 'bursts' : 'steady' }
      : null;
    return {
      measured,
      presetId: PRESET_BY_ID[s.presetId] || (s.presetId === 'measured' && measured) ? s.presetId : def.presetId,
      minutes: TIMERS.includes(s.minutes) ? s.minutes : def.minutes,
      volume: typeof s.volume === 'number' && s.volume >= 0.05 && s.volume <= 1 ? s.volume : def.volume,
      customGains: Array.isArray(s.customGains) && s.customGains.length === 5 ? s.customGains.map((g) => Math.max(-18, Math.min(12, Number(g) || 0))) : def.customGains,
    };
  } catch {
    return def;
  }
}

export function init({ root, createContext, createMeasureContext, createRenderContext, openSource = () => openMicSource(), captureOptions = {}, storage, purchases = createPurchases({ storage, webFree: true }), openSettings = openAppSettings }) {
  const state = loadState(storage);
  const engine = new MaskEngine({ createContext });
  engine.volume = state.volume;
  engine.customGains = state.customGains.slice();
  engine.presetId = state.presetId;

  // A saved measurement needs its level trim recomputed after a relaunch.
  const applyMeasured = (m, trim) => {
    engine.setMeasured({ base: m.base, gains: m.gains, trim });
    if (engine.voice && engine.voice.preset.id === 'measured') engine.voice.trim.gain.value = trim;
  };
  const trimFor = async (m) => {
    try { return await computeTrim(createRenderContext, { ...MEASURED_TEMPLATE, base: m.base }, m.gains); } catch { return 1; }
  };
  if (state.measured) {
    const saved = state.measured;
    engine.setMeasured({ base: saved.base, gains: saved.gains, trim: 1 });
    // The level is computed in the background. If the measurement was deleted or replaced
    // while that ran, the result belongs to a mask that no longer exists, so drop it.
    engine.measuredReady = trimFor(saved).then((t) => { if (state.measured === saved) applyMeasured(saved, t); });
  }

  const save = () => {
    try { storage && storage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
  };

  root.innerHTML = `
    <div id="home">
      <header class="top">
        <div>
          <h1>NapMask</h1>
          <p class="tagline">Pick the noise in your way, then nap.</p>
        </div>
        <a class="learn-link" id="learn-open" href="#/learn">Learn</a>
      </header>

      <div class="step"><span class="num" aria-hidden="true">1</span><h2>What's the noise?</h2></div>
      <div class="grid" id="presets" role="group" aria-label="Noise to cover"></div>
      <div class="detail" id="detail" aria-live="polite"></div>

      <section class="card measure" aria-labelledby="meas-h">
        <h2 id="meas-h">Or measure your room</h2>
        <p>Hold your phone where you'll nap while the noise is happening, then tap Measure your space. Do it before starting a mask. <a href="#/learn">How it works and your privacy</a></p>
        <div id="gate" aria-live="polite"></div>
        <button class="listen" id="listen">Measure your space</button>
        <canvas id="live" hidden role="img" aria-label="Live spectrum of the noise being heard"></canvas>
        <p class="status" id="meas-status" role="status"></p>
        <div id="mic-help" hidden><button class="chip" data-act="settings">Open Settings</button></div>
        <button class="chip" id="del-measure" hidden>Delete saved measurement</button>
      </section>

      <div class="step"><span class="num" aria-hidden="true">2</span><h2>How long is your nap?</h2></div>
      <div class="chips" id="timers" role="group" aria-label="Nap length"></div>

      <div class="step"><span class="num" aria-hidden="true">3</span><h2>Start</h2></div>
      <button class="play" id="play" data-playing="false">Start mask</button>
      <p class="status" id="status" role="status"></p>
      <div class="level">
        <label for="vol"><b>Level</b></label>
        <input id="vol" type="range" min="0.05" max="1" step="0.01" />
      </div>
      <p class="hint">Keep it just loud enough to cover the noise. It fades out at the end but does not sound an alarm, so set one on your phone. <a href="#/learn">How it works</a></p>

      <footer class="foot">
        <p>Not a medical device. Long, loud playback can damage hearing, so keep the level low.</p>
      </footer>
    </div>

    <div id="learn" hidden>
      <header class="top">
        <div>
          <h1>How NapMask works</h1>
          <p class="tagline">The reasoning behind the masks.</p>
        </div>
      </header>
      <a class="back-link" id="learn-back" href="#/">Back to NapMask</a>

      <section class="card" aria-labelledby="why-h">
        <h2 id="why-h">Why would anyone choose “Traffic” to nap to?</h2>
        <p>You're not choosing it because it's pleasant. You're choosing it because it covers a sound you can't control.</p>
        <p>A sound gets noticed when it stands out from what's already around it at the same pitch. Road noise is mostly a low rumble with a hiss on top. A steady sound with energy in that same range raises the background there, so a passing truck or a horn stands out less.</p>
        <p>The mask is steady on purpose. Sudden changes tend to pull your attention more than a constant sound at the same level. A mask that never changes gives your ear nothing new to react to, while the real noise gets partly buried under it.</p>
        <p>That is also why a nice-sounding track like rain or ocean waves can fail. If it has no energy where your noise lives, the noise comes straight through. Pick the mask by what it covers, not by how it sounds.</p>
        <p>Masking can make a steady or repeating noise less noticeable. It will not completely hide a very loud sound. Keep it just loud enough to cover the noise.</p>
      </section>

      <section class="card" id="learn-masks" aria-labelledby="masks-h">
        <h2 id="masks-h">The two masks</h2>
      </section>

      <section class="card" aria-labelledby="meas-learn-h">
        <h2 id="meas-learn-h">Measure your space</h2>
        <p>Hold your phone where you'll nap, wait until the noise is happening, and tap Measure your space. It listens once, for as long as you let it (at least 5 seconds, 60 at most), then builds a mask shaped to what it heard.</p>
        <p>The audio is analyzed on your phone and thrown away. Only the frequency shape is kept, and you can delete it any time. Do this before you start a mask, because the microphone would hear the mask too.</p>
        <p>Phone microphones tend to be weakest at low frequencies, so a measured mask does not trust the measurement below about 100 Hz and holds its 100 Hz level from there down. The graphs show shape only; set the level by ear.</p>
      </section>

      <section class="card tip" aria-labelledby="spk-h">
        <h2 id="spk-h">Best on a full-range speaker</h2>
        <p>Play this through a speaker with a full frequency response, including the low end. Traffic lives in the low frequencies, and small speakers, including many phone speakers, are weakest in that range. If the low end never leaves the speaker, the mask cannot cover what it is meant to cover. Headphones also work if you can nap in them.</p>
      </section>

      <section class="card" aria-labelledby="fine-h">
        <h2 id="fine-h">Good to know</h2>
        <p>The mask shapes come from general acoustics and are starting points, not guarantees. They have not been tested on sleepers. Tune by ear.</p>
        <p>The mask fades out over the last stretch of the nap. It does not sound an alarm, so set one on your phone.</p>
        <p>Long, loud playback can damage hearing. Keep the level low.</p>
      </section>
      <a class="back-link" href="#/">Back to NapMask</a>
    </div>

    <div class="sheet" id="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-h" hidden>
      <div class="sheet-card">
        <h2 id="sheet-h">Unlock Custom and Measure</h2>
        <p><b>Custom</b> lets you shape a mask by hand with sliders. <b>Measure your space</b> listens to your room once and builds a mask to match. One purchase, no subscription. Traffic stays free.</p>
        <div id="sheet-gate" aria-live="polite"></div>
        <button class="chip" id="sheet-close">Not now</button>
      </div>
    </div>
  `;

  // The Learn view: the per-mask explanations live here, built from the same data the app plays.
  const learnMasks = root.querySelector('#learn-masks');
  PRESETS.forEach((p) => {
    const d = document.createElement('div');
    d.innerHTML = `<h3>${esc(p.label)}</h3><p class="kv"><b>Covers:</b> ${esc(p.covers)}${p.offender ? ` (mostly ${esc(fmtHz(p.offender.lo))} to ${esc(fmtHz(p.offender.hi))})` : ''}</p><p class="kv"><b>Mask:</b> ${esc(p.maskDesc)}</p><p class="kv"><b>Why it works:</b> ${esc(p.why)}</p>`;
    learnMasks.appendChild(d);
  });

  const $ = (sel) => root.querySelector(sel);
  const presetsEl = $('#presets');
  const detailEl = $('#detail');
  const timersEl = $('#timers');
  const playEl = $('#play');
  const statusEl = $('#status');
  const volEl = $('#vol');
  const listenEl = $('#listen');
  const liveEl = $('#live');
  const measStatusEl = $('#meas-status');
  const delMeasureEl = $('#del-measure');
  const homeEl = $('#home');
  const learnEl = $('#learn');
  // Two views in one page: the use screen and the Learn screen. A mask keeps playing while Learn is open.
  function showView(scroll = false) {
    const learn = typeof window !== 'undefined' && window.location && window.location.hash === '#/learn';
    learnEl.hidden = !learn;
    homeEl.hidden = learn;
    if (!learn) { try { renderDetail(); } catch { /* not ready on first call */ } }
    if (scroll) { try { window.scrollTo(0, 0); } catch { /* no scrolling here */ } }
  }
  if (typeof window !== 'undefined') window.addEventListener('hashchange', () => showView(true));
  const gateEl = $('#gate');
  const sheetEl = $('#sheet');
  const sheetGateEl = $('#sheet-gate');
  const micHelpEl = $('#mic-help');

  // ---- presets ----
  function makePresetButton(p, rangeText) {
    const b = document.createElement('button');
    b.className = 'preset';
    b.dataset.id = p.id;
    b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `<span class="p-name">${esc(p.label)}</span><span class="p-range">${esc(rangeText)}</span>${p.needsLowEnd ? '<span class="p-low">Needs low end</span>' : ''}`;
    b.addEventListener('click', () => { selectPreset(p.id); if (isLocked(p.id)) openSheet(); });
    return b;
  }
  PRESETS.forEach((p) => {
    const range = p.offender ? `${fmtHz(p.offender.lo)} – ${fmtHz(p.offender.hi)}` : p.covers;
    presetsEl.appendChild(makePresetButton(p, range));
  });
  function syncMeasuredButton() {
    const existing = presetsEl.querySelector('.preset[data-id="measured"]');
    if (state.measured && !existing) presetsEl.insertBefore(makePresetButton(MEASURED_TEMPLATE, 'Built from your measurement'), presetsEl.firstChild);
    if (!state.measured && existing) existing.remove();
    // The delete button lives in the measure card, so it shows whenever a measurement
    // is saved, whichever preset is selected.
    delMeasureEl.hidden = !state.measured;
  }
  syncMeasuredButton();

  // ---- the one-time unlock: Custom and room measurement ----
  const isOwned = () => purchases.state === 'owned';
  const isLocked = (id) => (id === 'custom' || id === 'measured') && !isOwned();

  // Same block in the measure card and in the Custom / Your room detail panel.
  function gateHtml(inSheet = false) {
    const s = purchases.state;
    const msg = purchases.message ? `<p class="status gate-msg" role="status">${esc(purchases.message)}</p>` : '';
    if (s === 'owned') return '';
    if (s === 'checking') return '<p class="hint">Checking your purchase…</p>';
    if (s === 'unavailable') return `<p class="hint">${esc(purchases.message || 'Purchases are not available right now.')}${inSheet ? ' The unlock cannot be offered until the App Store answers.' : ''}</p><button class="chip" data-act="retry">Try again</button>${purchases.diag ? `<p class="hint diag">Details: ${esc(purchases.diag)}</p>` : ''}`;
    const dis = purchases.busy ? ' disabled' : '';
    return (inSheet ? '' : `<p class="kv"><b>Free:</b> Traffic. <b>One-time unlock:</b> Custom sliders and room measurement. Pay once. No subscription.</p>`)
      + `<button class="listen" data-act="unlock"${dis}>Unlock for ${esc(purchases.price)}</button>`
      + `<button class="chip" data-act="restore"${dis}>Restore purchase</button>${msg}`;
  }

  function renderGate() {
    gateEl.innerHTML = gateHtml();
    listenEl.hidden = false; // always visible: a locked tap opens the unlock sheet instead of hiding the feature
    listenEl.dataset.locked = String(!isOwned());
    if (isOwned()) closeSheet(); else renderSheet();
  }

  // The unlock popup: opened by tapping anything locked (Custom, Measure, Start on a locked mask).
  function renderSheet() { if (!sheetEl.hidden) sheetGateEl.innerHTML = gateHtml(true); }
  function openSheet() {
    if (isOwned()) return;
    sheetEl.hidden = false;
    renderSheet();
    const first = sheetEl.querySelector('button'); if (first && first.focus) first.focus();
  }
  function closeSheet() { sheetEl.hidden = true; }
  $('#sheet-close').addEventListener('click', closeSheet);
  sheetEl.addEventListener('click', (e) => { if (e.target === sheetEl) closeSheet(); });

  function updateCustomTile() {
    const tile = presetsEl.querySelector('.preset[data-id="custom"]');
    if (!tile) return;
    let tag = tile.querySelector('.p-lock');
    if (isOwned()) { if (tag) tag.remove(); return; }
    if (!tag) { tag = document.createElement('span'); tag.className = 'p-lock'; tile.appendChild(tag); }
    tag.textContent = 'Needs unlock';
  }

  root.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'unlock') purchases.buy();
    else if (btn.dataset.act === 'restore') purchases.restore();
    else if (btn.dataset.act === 'retry') purchases.start();
    else if (btn.dataset.act === 'settings') {
      openSettings().then((ok) => {
        if (!ok) measStatusEl.textContent = 'Open the Settings app, tap NapMask, and turn on Microphone. Then come back and tap Measure your space.';
      });
    }
  });

  let measureCtx = null;
  function getMeasureCtx() {
    if (!measureCtx) {
      try { measureCtx = createMeasureContext(); } catch { measureCtx = false; }
    }
    return measureCtx || null;
  }

  // A drawing problem must never take the player down with it.
  function drawProfile(canvas, preset, noise) {
    try { return drawProfileUnsafe(canvas, preset, noise); } catch { return false; }
  }

  function drawProfileUnsafe(canvas, preset, noise) {
    const g = canvas.getContext && canvas.getContext('2d');
    const mctx = getMeasureCtx();
    if (!g || !mctx) return false;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const W = Math.max(280, canvas.clientWidth || 320);
    const H = 190;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#F5F4EF';
    g.fillRect(0, 0, W, H);
    const pad = { l: 34, r: 10, t: 12, b: 26 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
    const fMin = 20, fMax = 16000, dMin = -48;
    const x = (f) => pad.l + (Math.log(f / fMin) / Math.log(fMax / fMin)) * pw;
    const y = (d) => pad.t + (Math.max(dMin, Math.min(0, d)) / dMin) * ph;

    // grid + axis labels
    g.strokeStyle = 'rgba(43,58,82,0.18)';
    g.fillStyle = '#1A1A2E';
    g.font = '11px -apple-system, Helvetica, Arial, sans-serif';
    g.lineWidth = 1;
    g.textAlign = 'center';
    [50, 100, 500, 1000, 5000, 10000].forEach((f) => {
      g.beginPath(); g.moveTo(x(f), pad.t); g.lineTo(x(f), pad.t + ph); g.stroke();
      g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x(f), H - 8);
    });
    g.textAlign = 'right';
    [0, -12, -24, -36, -48].forEach((d) => {
      g.beginPath(); g.moveTo(pad.l, y(d)); g.lineTo(pad.l + pw, y(d)); g.stroke();
      g.fillText(`${d}`, pad.l - 4, y(d) + 4);
    });

    // the sound being covered: a measured spectrum, or the typical range of a preset
    if (noise) {
      const top = Math.max(...noise.db);
      g.beginPath();
      noise.fc.forEach((f, i) => { const px = x(f), py = y(noise.db[i] - top); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); });
      g.lineTo(x(noise.fc[noise.fc.length - 1]), pad.t + ph);
      g.lineTo(x(noise.fc[0]), pad.t + ph);
      g.closePath();
      g.fillStyle = 'rgba(212,134,11,0.30)';
      g.fill();
      g.strokeStyle = '#D4860B';
      g.lineWidth = 1.5;
      g.stroke();
    } else if (preset.offender) {
      const x0 = x(preset.offender.lo), x1 = x(preset.offender.hi);
      g.fillStyle = 'rgba(212,134,11,0.30)';
      g.fillRect(x0, pad.t, x1 - x0, ph);
      g.strokeStyle = '#D4860B';
      g.lineWidth = 1.5;
      g.strokeRect(x0, pad.t, x1 - x0, ph);
    }

    // the mask
    const N = Math.max(60, Math.round(pw / 3));
    const freqs = new Float32Array(N);
    for (let i = 0; i < N; i++) freqs[i] = fMin * Math.pow(fMax / fMin, i / (N - 1));
    const curve = maskResponse(mctx, preset, preset.id === 'measured' ? engine.measuredGains : engine.customGains, freqs);
    g.beginPath();
    for (let i = 0; i < N; i++) {
      const px = x(freqs[i]), py = y(curve[i]);
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.lineTo(x(freqs[N - 1]), pad.t + ph);
    g.lineTo(x(freqs[0]), pad.t + ph);
    g.closePath();
    g.fillStyle = 'rgba(61,122,111,0.22)';
    g.fill();
    g.beginPath();
    for (let i = 0; i < N; i++) {
      const px = x(freqs[i]), py = y(curve[i]);
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.strokeStyle = '#3D7A6F';
    g.lineWidth = 3;
    g.stroke();
    return true;
  }

  function renderDetail() {
    const p = engine.getPreset(state.presetId); // what is selected, which can be a locked preset the engine is not playing
    const isMeasured = p.id === 'measured';
    const showBand = !!p.offender || isMeasured;
    const m = state.measured;
    detailEl.innerHTML = `
      <h3>${esc(p.label)}${p.needsLowEnd ? '<span class="badge">Needs low end</span>' : ''}</h3>
      <p class="kv"><b>Covers:</b> ${esc(p.covers)}${p.offender ? ` (mostly ${esc(fmtHz(p.offender.lo))} to ${esc(fmtHz(p.offender.hi))})` : ''}${isMeasured && m ? ` (${m.seconds} s of listening, ${m.mode === 'bursts' ? 'followed the bursts' : 'steady noise'})` : ''}</p>
      ${isMeasured && m ? `<p class="kv"><b>Mask:</b> ${esc(`${m.base[0].toUpperCase()}${m.base.slice(1)} noise shaped to what it heard`)}</p>` : ''}
      <canvas id="profile" role="img" aria-label="Frequency profile of the ${esc(p.label)} mask"></canvas>
      <p class="legend"><span><i class="sw-mask"></i>Mask level by pitch</span>${showBand ? `<span><i class="sw-band"></i>${isMeasured ? 'What it heard' : 'Where the noise lives'}</span>` : ''}</p>
      ${p.needsLowEnd ? '<p class="hint">Needs a speaker with a full low end. <a href="#/learn">Why</a></p>' : ''}
      ${isMeasured ? '<p class="hint">Phone microphones are weak at low pitches, so this mask holds its 100 Hz level from there down. <a href="#/learn">Why</a></p>' : ''}
      ${isLocked(p.id) ? `<div class="lockbox">${gateHtml()}</div>` : ''}
      ${p.id === 'custom' && !isLocked(p.id) ? '<div class="sliders" id="sliders"></div>' : ''}
    `;
    if (p.id === 'custom' && !isLocked(p.id)) {
      const box = detailEl.querySelector('#sliders');
      CUSTOM_BANDS.forEach((b, i) => {
        const lab = document.createElement('label');
        lab.innerHTML = `<span>${esc(b.label)}</span><input type="range" min="-18" max="12" step="1" aria-label="${esc(b.name)} band, ${esc(b.label)}" /><output></output>`;
        const inp = lab.querySelector('input');
        const out = lab.querySelector('output');
        inp.value = String(engine.customGains[i]);
        out.textContent = `${engine.customGains[i] > 0 ? '+' : ''}${engine.customGains[i]} dB`;
        inp.addEventListener('input', () => {
          const v = Number(inp.value);
          engine.setCustomGain(i, v);
          state.customGains[i] = v;
          out.textContent = `${v > 0 ? '+' : ''}${v} dB`;
          drawProfile(detailEl.querySelector('#profile'), p);
          save();
        });
        box.appendChild(lab);
      });
    }
    drawProfile(detailEl.querySelector('#profile'), p, isMeasured && m ? { fc: m.fc, db: m.db } : null);
  }

  function selectPreset(id) {
    state.presetId = id;
    save();
    // A locked preset can be looked at, but the engine never plays it.
    if (!isLocked(id)) { if (engine.playing) engine.switchPreset(id); else engine.presetId = id; }
    presetsEl.querySelectorAll('.preset').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
    renderDetail();
    updateStatus();
  }

  // ---- timers ----
  TIMERS.forEach((m) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.min = String(m);
    b.setAttribute('aria-pressed', 'false');
    b.textContent = m === 0 ? 'No timer' : `${m} min`;
    b.addEventListener('click', () => {
      state.minutes = m;
      save();
      timersEl.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(Number(c.dataset.min) === m)));
      if (engine.playing) engine.setTimer(m);
      updateStatus();
    });
    timersEl.appendChild(b);
  });

  // ---- play ----
  let tick = null;
  function updateStatus() {
    const p = engine.getPreset(engine.presetId) || PRESET_BY_ID.traffic;
    if (!engine.playing) {
      playEl.textContent = 'Start mask';
      playEl.dataset.playing = 'false';
      statusEl.textContent = '';
      if (tick) { clearInterval(tick); tick = null; }
      return;
    }
    playEl.textContent = 'Stop';
    playEl.dataset.playing = 'true';
    const left = engine.remainingSeconds();
    statusEl.textContent = left === null ? `Playing the ${p.label} mask.` : `Playing the ${p.label} mask. Fading out in ${fmtClock(left)}.`;
    if (!tick) tick = setInterval(updateStatus, 1000);
  }
  engine.onChange = updateStatus;

  playEl.addEventListener('click', async () => {
    if (engine.playing) { engine.stop(); return; }
    if (isLocked(state.presetId)) {
      statusEl.textContent = `${PRESET_BY_ID[state.presetId] ? PRESET_BY_ID[state.presetId].label : 'Your room'} needs the one-time unlock. Pick a free noise above, or unlock it.`;
      openSheet();
      return;
    }
    try {
      await engine.start(state.presetId, { volume: state.volume, minutes: state.minutes });
    } catch (e) {
      statusEl.textContent = 'Could not start audio. Tap Start again.';
      return;
    }
    updateStatus();
  });

  volEl.value = String(state.volume);
  volEl.addEventListener('input', () => {
    state.volume = Number(volEl.value);
    engine.setVolume(state.volume);
    save();
  });

  // ---- measure the room ----
  let capture = null;
  let liveTick = null;
  const minS = captureOptions.minSeconds ?? 5;
  const maxS = captureOptions.maxSeconds ?? 60;

  function endListeningUi() {
    if (liveTick) { clearInterval(liveTick); liveTick = null; }
    liveEl.hidden = true;
    listenEl.textContent = 'Measure your space';
    playEl.disabled = false;
    capture = null;
  }

  function micMessage(e) {
    if (e && e.name === 'NotAllowedError') return 'Microphone access was denied. Turn it on for NapMask in Settings, then come back and tap Measure your space.';
    if (e && e.name === 'NotFoundError') return 'No microphone was found.';
    if (e && e.name === 'NotSupportedError') return 'This device does not allow microphone access here.';
    return 'Could not open the microphone. Try again.';
  }

  function updateLive() {
    if (!capture) return;
    const secs = capture.elapsed;
    measStatusEl.textContent = `Listening… ${Math.floor(secs)} s. ${secs < minS ? `Keep going to at least ${minS} s.` : 'Stop whenever the graph stops changing.'} It ends by itself at ${maxS} s.`;
    const avg = capture.live();
    if (avg && liveEl.getContext) {
      drawProfile(liveEl, { id: 'live', hp: 20, lp: 20000, base: 'white', peaks: [], offender: null }, { fc: ANALYSIS_CENTERS, db: avg });
    }
  }

  async function handleDone(result) {
    endListeningUi();
    if (!result.ok) {
      measStatusEl.textContent = result.reason === 'too_short'
        ? `That was too short. Let it listen for at least ${minS} seconds.`
        : result.reason === 'too_quiet'
          ? 'It heard almost nothing. Move the phone closer to the noise, make sure the noise is happening, and try again.'
          : 'Listening stopped.';
      return;
    }
    measStatusEl.textContent = 'Building the mask…';
    try {
      const fit = fitMask(getMeasureCtx(), result.profile);
      const trim = await trimFor({ base: fit.base, gains: fit.gains });
      state.measured = {
        fc: result.profile.fc, db: result.profile.db.map((v) => Math.round(v * 10) / 10),
        base: fit.base, gains: fit.gains, seconds: Math.round(result.seconds), mode: result.profile.mode,
      };
      applyMeasured(state.measured, trim);
      engine.measuredReady = null;
      save();
      syncMeasuredButton();
      selectPreset('measured');
      measStatusEl.textContent = `Built "Your room" from ${state.measured.seconds} seconds of listening. The audio was not saved.`;
    } catch (e) {
      measStatusEl.textContent = 'Could not build a mask from that. Try again.';
    }
  }

  async function startListening() {
    if (engine.playing) engine.stop(); // the microphone would hear the mask
    micHelpEl.hidden = true;
    measStatusEl.textContent = 'Asking for the microphone…';
    const c = new Capture({ openSource, ...captureOptions, onDone: handleDone });
    try {
      await c.start();
    } catch (e) {
      measStatusEl.textContent = micMessage(e);
      micHelpEl.hidden = !(e && e.name === 'NotAllowedError'); // only a refusal needs Settings
      return;
    }
    capture = c;
    playEl.disabled = true;
    listenEl.textContent = 'Stop and build mask';
    liveEl.hidden = false;
    updateLive();
    liveTick = setInterval(updateLive, 200);
  }

  listenEl.addEventListener('click', () => {
    if (capture) capture.finish();
    else if (isOwned()) startListening();
    else openSheet();
  });

  // The microphone must not stay open if the app goes to the background.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && capture) {
      capture.cancel();
      endListeningUi();
      measStatusEl.textContent = 'Listening stopped because the app went to the background.';
    }
  });

  delMeasureEl.addEventListener('click', deleteMeasured);
  function deleteMeasured() {
    state.measured = null;
    engine.clearMeasured();
    if (state.presetId === 'measured') state.presetId = engine.presetId; // clearMeasured moved the engine off it
    save();
    syncMeasuredButton();
    selectPreset(engine.presetId);
    measStatusEl.textContent = 'Measurement deleted.';
  }

  // initial paint
  timersEl.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(Number(c.dataset.min) === state.minutes)));
  selectPreset(state.presetId);
  showView();

  // Whenever the purchase state changes, redraw everything that depends on it.
  function onPurchaseChange() {
    renderGate();
    updateCustomTile();
    if (isOwned() && !engine.playing) engine.presetId = state.presetId; // a preset that was locked is now playable
    renderDetail();
  }
  purchases.onChange = onPurchaseChange;
  onPurchaseChange();
  purchases.start(); // gated on deviceready inside

  return { engine, state, purchases };
}

// Auto-start in a real page (not when imported by tests).
if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__NAPMASK_TEST__) {
  const boot = () => {
    const AC = window.AudioContext || window.webkitAudioContext;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    let storage = null;
    try { storage = window.localStorage; } catch { /* blocked */ }
    init({
      root: document.getElementById('app'),
      createContext: () => new AC(),
      createMeasureContext: () => new OAC(1, 1, 48000),
      createRenderContext: (sec) => new OAC(2, Math.floor(sec * 48000), 48000),
      storage,
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}
