// UI flow for "measure your room": real src/main.js in jsdom with a scripted
// microphone. Checks the screen states, persistence, and that the microphone is
// released on every path.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { OfflineAudioContext } from 'node-web-audio-api';
import { PRESETS } from '../src/presets.js';
import { renderPreset, framesFromSignal } from './helpers.mjs';
import { fakePurchases } from './fake-purchases.mjs';

let failures = 0;
const fail = (m) => { failures++; console.log('  FAIL', m); };
const ok = (m) => console.log('  ok  ', m);
const check = (c, m) => (c ? ok(m) : fail(m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, ms = 6000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await sleep(10); return cond(); };

const errors = [];
const dom = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/<script[^>]*><\/script>/, ''), { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
window.__NAPMASK_TEST__ = true;
window.addEventListener('error', (e) => errors.push(e.message));
globalThis.window = window;
globalThis.document = window.document;
const drawn = { bad: 0, strokes: 0 };
window.HTMLCanvasElement.prototype.getContext = function () {
  const rec = (name) => (...a) => { if (name === 'stroke') drawn.strokes++; for (const v of a) if (typeof v === 'number' && !Number.isFinite(v)) drawn.bad++; };
  return new Proxy({}, { get: (_, k) => (typeof k === 'string' ? rec(k) : undefined), set: () => true });
};
const { init } = await import('../src/main.js');

// scripted microphone: real traffic-noise spectra, cycled
const [sig] = await renderPreset(PRESETS.find((p) => p.id === 'traffic'), 8, { seed: 5 });
const frames = framesFromSignal(sig.subarray(48000));
const sources = [];
const mkOpen = ({ rms = 0.05, deny = false } = {}) => async () => {
  if (deny) { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e; }
  let i = 0;
  const s = { sampleRate: 48000, fftSize: 8192, closed: 0, reads: 0, read() { s.reads++; return { db: frames[i++ % frames.length], rms }; }, close() { s.closed++; } };
  sources.push(s);
  return s;
};
const mkCtx = () => { const c = new OfflineAudioContext(2, 48000 * 10, 48000); c.resume = async () => {}; c.suspend = async () => {}; return c; };
const mkRender = (sec) => new OfflineAudioContext(2, Math.floor(sec * 48000), 48000);
const mkMeasure = () => new OfflineAudioContext(1, 1, 48000);
const storage = window.localStorage;
storage.clear();
const launch = (open, extra = {}) => {
  const root = window.document.createElement('main');
  window.document.body.appendChild(root);
  const app = init({ root, createContext: mkCtx, createMeasureContext: mkMeasure, createRenderContext: mkRender, openSource: open, captureOptions: { frameMs: 10, minSeconds: 0.08, maxSeconds: 0.6 }, storage, purchases: fakePurchases('owned'), ...extra });
  const $ = (s) => root.querySelector(s);
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  return { root, app, $, click };
};

console.log('1. Card copy');
let u = launch(mkOpen());
const txt = u.root.textContent;
check(txt.includes('Or measure your room') && txt.includes('at least 5 seconds, 60 at most'), 'card states the listening length (5 s minimum, 60 s maximum)');
check(txt.includes('analyzed on your phone and thrown away') && txt.includes('you can delete it any time'), 'privacy statement shown before listening');
check(!u.$('#live') || u.$('#live').hidden, 'live graph hidden until listening starts');
check(u.$('#del-measure').hidden === true, 'delete button hidden when nothing is saved');

console.log('2. Listen, stop, build');
await u.app.engine.start('traffic', { volume: 0.5, minutes: 0 });
check(u.app.engine.playing, 'mask playing before measuring (setup)');
u.click(u.$('#listen'));
check(await waitFor(() => u.$('#listen').textContent === 'Stop and build mask'), 'Listen -> button reads Stop and build mask');
check(!u.app.engine.playing && u.$('#play').disabled, 'a playing mask is stopped and Start is disabled while listening');
check(!u.$('#live').hidden && sources.length === 1 && sources[0].closed === 0, 'live graph shown, microphone open');
check(await waitFor(() => /Listening… \d+ s/.test(u.$('#meas-status').textContent) && sources[0].reads >= 8), `status while listening: "${u.$('#meas-status').textContent}"`);
u.click(u.$('#listen'));
check(await waitFor(() => u.$('.preset[data-id="measured"]')?.getAttribute('aria-pressed') === 'true'), '"Your room" button appears and is selected');
check(sources[0].closed === 1 && !u.$('#play').disabled && u.$('#listen').textContent === 'Measure your space', 'microphone released, Start enabled again, button reset');
check(u.$('#meas-status').textContent.includes('The audio was not saved'), `status: "${u.$('#meas-status').textContent}"`);
check(u.$('#detail h3').textContent.includes('Your room') && !!u.$('#del-measure') && u.$('#detail .legend').textContent.includes('What it heard'), 'detail panel shows Your room, what it heard, and a delete button');
check(u.$('#detail').textContent.includes('holds its 100 Hz level'), 'low-end limitation explained on the detail panel');
check(drawn.strokes > 0 && drawn.bad === 0, `graphs drew with finite coordinates (${drawn.strokes} strokes)`);

console.log('3. What is stored');
const stored = JSON.parse(storage.getItem('napmask.v1'));
const m = stored.measured;
check(m && m.fc.length === 24 && m.db.length === 24 && m.gains.length === 8 && ['white', 'pink', 'brown'].includes(m.base) && typeof m.seconds === 'number', `measured profile saved: ${m && m.base} base, ${m && m.seconds} s, ${m && m.mode}`);
let longest = 0;
JSON.stringify(stored, (k, v) => { if (Array.isArray(v)) longest = Math.max(longest, v.length); return v; });
check(longest <= 24, `no stored array longer than 24 numbers (longest ${longest}), so no audio is kept`);

console.log('4. Plays, and the level is trimmed');
u.click(u.$('#play'));
check(await waitFor(() => u.app.engine.playing), 'Start plays the measured mask');
check(u.app.engine.voice.preset.id === 'measured' && Number.isFinite(u.app.engine.measuredPreset.trim) && u.app.engine.measuredPreset.trim > 0 && u.app.engine.measuredPreset.trim !== 1, `voice is the measured mask, trim ${u.app.engine.measuredPreset.trim.toFixed(3)}`);
u.click(u.$('#play'));

console.log('5. Failure paths each release the microphone and recover');
u = launch(mkOpen());
u.click(u.$('#listen'));
await waitFor(() => u.$('#listen').textContent === 'Stop and build mask');
u.click(u.$('#listen')); // immediately: shorter than the minimum
check(await waitFor(() => /too short/.test(u.$('#meas-status').textContent)) && sources.at(-1).closed === 1 && !u.$('#play').disabled, `too short: "${u.$('#meas-status').textContent}"`);

u = launch(mkOpen({ rms: 0 }));
u.click(u.$('#listen'));
await waitFor(() => sources.at(-1).reads >= 12);
u.click(u.$('#listen'));
check(await waitFor(() => /heard almost nothing/.test(u.$('#meas-status').textContent)) && sources.at(-1).closed === 1, `silence: "${u.$('#meas-status').textContent}"`);

const before = sources.length;
let settingsOpened = 0, settingsResult = true;
u = launch(mkOpen({ deny: true }), { openSettings: async () => { settingsOpened++; return settingsResult; } });
check(u.$('#mic-help').hidden === true, 'Open Settings is hidden before any refusal');
u.click(u.$('#listen'));
check(await waitFor(() => /denied/.test(u.$('#meas-status').textContent)) && !u.$('#play').disabled && u.$('#listen').textContent === 'Measure your space' && sources.length === before, `permission denied: "${u.$('#meas-status').textContent}"`);
check(u.$('#mic-help').hidden === false && u.$('#mic-help [data-act="settings"]').textContent === 'Open Settings', 'after a refusal the Open Settings button appears');
u.click(u.$('#mic-help [data-act="settings"]'));
await sleep(20);
check(settingsOpened === 1, 'tapping it asks iOS to open Settings');
settingsResult = false;
u.click(u.$('#mic-help [data-act="settings"]'));
check(await waitFor(() => /Open the Settings app, tap NapMask/.test(u.$('#meas-status').textContent)), 'if Settings cannot be opened, the steps are spelled out instead');
u.click(u.$('#listen'));
await sleep(30);
check(u.$('#mic-help').hidden === false, 'a second refusal keeps the button');
// refused first, then allowed in Settings: the next Listen works and the button goes away
const flip = { deny: true };
const okOpen = mkOpen();
u = launch(async () => { if (flip.deny) { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e; } return okOpen(); });
u.click(u.$('#listen'));
await waitFor(() => /denied/.test(u.$('#meas-status').textContent));
check(u.$('#mic-help').hidden === false, 'refused: button shown');
flip.deny = false;
u.click(u.$('#listen'));
check(await waitFor(() => u.$('#listen').textContent === 'Stop and build mask') && u.$('#mic-help').hidden === true, 'after permission is turned on, Listen works and the Open Settings button is gone');
u.click(u.$('#listen'));
await waitFor(() => !!u.$('.preset[data-id="measured"]'));
// a different failure is not fixed by Settings, so no button
u = launch(async () => { const e = new Error('none'); e.name = 'NotFoundError'; throw e; });
u.click(u.$('#listen'));
check(await waitFor(() => /No microphone was found/.test(u.$('#meas-status').textContent)) && u.$('#mic-help').hidden === true, 'no-microphone error does not offer Settings');

u = launch(mkOpen());
u.click(u.$('#listen'));
await waitFor(() => u.$('#listen').textContent === 'Stop and build mask');
Object.defineProperty(window.document, 'hidden', { value: true, configurable: true });
window.document.dispatchEvent(new window.Event('visibilitychange'));
check(sources.at(-1).closed === 1 && /background/.test(u.$('#meas-status').textContent) && !u.$('#play').disabled, `app backgrounded while listening: microphone released ("${u.$('#meas-status').textContent}")`);
Object.defineProperty(window.document, 'hidden', { value: false, configurable: true });

u = launch(mkOpen());
u.click(u.$('#listen'));
check(await waitFor(() => u.$('#listen').textContent === 'Measure your space' && sources.at(-1).closed === 1 && !!u.$('.preset[data-id="measured"]'), 8000), 'left running: stops itself at the cap and builds the mask');

console.log('6. Relaunch and delete');
u = launch(mkOpen());
check(!!u.$('.preset[data-id="measured"]') && u.$('.preset[aria-pressed="true"]').dataset.id === 'measured', 'measurement and selection restored after relaunch');
await u.app.engine.measuredReady;
check(u.app.engine.measuredPreset && u.app.engine.measuredPreset.trim !== 1 && Number.isFinite(u.app.engine.measuredPreset.trim), `trim recomputed on launch (${u.app.engine.measuredPreset.trim.toFixed(3)})`);
// Delete must be reachable whenever a measurement exists, whichever preset is selected.
check(!!u.$('#del-measure') && !u.$('#del-measure').closest('[hidden]'), 'delete button visible with "Your room" selected');
u.click(u.$('.preset[data-id="traffic"]'));
check(u.$('.preset[aria-pressed="true"]').dataset.id === 'traffic', 'switched to Traffic (setup)');
check(!!u.$('#del-measure') && !u.$('#del-measure').closest('[hidden]') && u.$('#del-measure').hidden !== true, 'delete button STILL visible with Traffic selected');
u.click(u.$('.preset[data-id="custom"]'));
check(!!u.$('#del-measure') && u.$('#del-measure').hidden !== true, 'delete button still visible with Custom selected');
u.click(u.$('.preset[data-id="measured"]'));
u.click(u.$('#del-measure'));
check(u.$('#del-measure').hidden === true, 'delete button hidden again once the measurement is gone');
check(!u.$('.preset[data-id="measured"]') && JSON.parse(storage.getItem('napmask.v1')).measured === null && u.$('.preset[aria-pressed="true"]').dataset.id === 'traffic' && /deleted/.test(u.$('#meas-status').textContent), 'delete removes it from screen and storage and falls back to Traffic');

console.log('7. Bad stored data');
storage.setItem('napmask.v1', JSON.stringify({ presetId: 'measured', measured: { fc: [1, 2], db: [1], gains: [], base: 'pink' } }));
let threw = false, uu;
try { uu = launch(mkOpen()); } catch { threw = true; }
check(!threw && !uu.$('.preset[data-id="measured"]') && uu.$('.preset[aria-pressed="true"]').dataset.id === 'traffic', 'malformed measurement is ignored; app opens on defaults');

console.log('8. Runtime errors');
check(errors.length === 0, `no window errors (${errors.join('; ')})`);
console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll measure-UI checks passed');
process.exit(failures ? 1 : 0);
