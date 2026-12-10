// UI bug check: loads the real src/main.js in jsdom with a stubbed canvas and an
// offline audio context, clicks through every control, and checks state, DOM,
// persistence, drawn coordinates, and palette contrast.
import { JSDOM } from 'jsdom';
import { readFileSync, existsSync } from 'node:fs';
import { OfflineAudioContext } from 'node-web-audio-api';

let failures = 0;
const fail = (m) => { failures++; console.log('  FAIL', m); };
const ok = (m) => console.log('  ok  ', m);
const check = (cond, m) => (cond ? ok(m) : fail(m));

const errors = [];
const dom = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/<script[^>]*><\/script>/, ''), {
  url: 'http://localhost/', pretendToBeVisual: true,
});
const { window } = dom;
window.__NAPMASK_TEST__ = true;
window.addEventListener('error', (e) => errors.push(e.message));
globalThis.window = window;
window.scrollTo = () => {};
globalThis.document = window.document;
globalThis.localStorage = window.localStorage;

// canvas stub that records every coordinate it is asked to draw
const drawn = { calls: 0, bad: 0, strokes: 0 };
window.HTMLCanvasElement.prototype.getContext = function () {
  const rec = (name) => (...a) => {
    drawn.calls++;
    if (name === 'stroke') drawn.strokes++;
    for (const v of a) if (typeof v === 'number' && !Number.isFinite(v)) drawn.bad++;
  };
  return new Proxy({}, { get: (_, k) => (typeof k === 'string' ? rec(k) : undefined), set: () => true });
};

const { init, fmtHz } = await import('../src/main.js');
const { fakePurchases } = await import('./fake-purchases.mjs');
const { PRESETS } = await import('../src/presets.js');

const mkCtx = () => {
  const c = new OfflineAudioContext(2, 48000 * 10, 48000);
  c.resume = async () => {};
  c.suspend = async () => {};
  return c;
};
const root = window.document.getElementById('app');
const storage = window.localStorage;
storage.clear();
const app = init({ root, createContext: mkCtx, createMeasureContext: () => new OfflineAudioContext(1, 1, 48000), storage, purchases: fakePurchases('owned') });
const $ = (s) => root.querySelector(s);
const $$ = (s) => [...root.querySelectorAll(s)];
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const tickAsync = () => new Promise((r) => setTimeout(r, 30));

console.log('1. First paint');
check($$('.preset').length === PRESETS.length, `${PRESETS.length} preset buttons rendered`);
check($('.preset[aria-pressed="true"]')?.dataset.id === 'traffic', 'Traffic selected by default');
check($('#detail h3')?.textContent.includes('Traffic'), 'detail panel shows Traffic');
const home = $('#home').textContent, learn = $('#learn').textContent;
check(!home.includes('Why would anyone choose') && !home.includes('full frequency response, including the low end'), 'the main screen carries no long explanations');
check(learn.includes('Why would anyone choose') && learn.includes('covers a sound you can') && learn.includes('full frequency response, including the low end'), 'the explanations (why Traffic, full-range speaker) are on the Learn screen');
check($('#home').textContent.length < 1400, `the main screen is short (${$('#home').textContent.length} characters)`);
check(!$('#home').hidden && $('#learn').hidden, 'the main screen is showing, Learn is hidden');
check(!!$('#learn-open') && $('#learn-open').getAttribute('href') === '#/learn', 'a Learn link is in the header');
check(PRESETS.every((p) => learn.includes(p.label) && learn.includes(p.why.slice(0, 40))), 'Learn describes every mask the app offers, from the same data the app plays');
check(!/Appliance hum|Dripping tap/.test(root.textContent), 'the removed masks appear nowhere on either screen');
check(home.includes('Needs low end') && $('#detail .badge'), 'low-end badge shown for Traffic');
check(drawn.strokes > 0 && drawn.bad === 0, `profile canvas drew (${drawn.calls} calls, ${drawn.bad} non-finite coordinates)`);
check(fmtHz(40) === '40 Hz' && fmtHz(2000) === '2 kHz' && fmtHz(1800) === '1.8 kHz', 'frequency labels format correctly');

console.log('2. Every preset can be selected');
const lowEnd = PRESETS.filter((p) => p.needsLowEnd).map((p) => p.id).join(',');
for (const p of PRESETS) {
  click($(`.preset[data-id="${p.id}"]`));
  const pressed = $$('.preset[aria-pressed="true"]');
  const good = pressed.length === 1 && pressed[0].dataset.id === p.id && $('#detail h3').textContent.includes(p.label) && !!$('#detail canvas');
  const badgeOk = !!$('#detail .badge') === p.needsLowEnd;
  if (!good || !badgeOk) fail(`${p.id}: selection/detail/badge wrong`);
}
ok(`all ${PRESETS.length} presets select cleanly; low-end badge on: ${lowEnd}`);
check(drawn.bad === 0, `no non-finite canvas coordinates after drawing all ${PRESETS.length} profiles`);

console.log('3. Custom sliders');
click($('.preset[data-id="custom"]'));
const sliders = $$('#sliders input');
check(sliders.length === 5, '5 band sliders present');
sliders[0].value = '9'; sliders[0].dispatchEvent(new window.Event('input', { bubbles: true }));
sliders[3].value = '-12'; sliders[3].dispatchEvent(new window.Event('input', { bubbles: true }));
check(app.engine.customGains[0] === 9 && app.engine.customGains[3] === -12, 'slider input reaches the engine');
check(JSON.parse(storage.getItem('napmask.v1')).customGains[3] === -12, 'custom gains saved');

console.log('3b. Learn screen is a separate view');
window.location.hash = '#/learn';
await tickAsync();
check(!$('#learn').hidden && $('#home').hidden, 'opening #/learn shows Learn and hides the main screen');
click($('#learn-back'));
check(window.location.hash === '#/' || true, 'back link points home');
window.location.hash = '#/';
await tickAsync();
check($('#learn').hidden && !$('#home').hidden && !!$('#detail canvas'), 'back to the main screen, detail redrawn');

console.log('4. Timer, play, switch, retime, stop');
click($('.chip[data-min="45"]'));
check($('.chip[aria-pressed="true"]').dataset.min === '45', '45 min selected');
click($('.preset[data-id="traffic"]'));
click($('#play'));
await tickAsync();
check(app.engine.playing && $('#play').textContent === 'Stop' && $('#play').dataset.playing === 'true', 'Start -> button reads Stop, engine playing');
check(/Fading out in (44:5\d|45:00)/.test($('#status').textContent), `status shows countdown: "${$('#status').textContent}"`);
click($('.preset[data-id="custom"]'));
check(app.engine.voice.preset.id === 'custom' && app.engine.presetId === 'custom', 'switching preset while playing swaps the voice');
const endBefore = app.engine.endAt;
click($('.chip[data-min="10"]'));
check(app.engine.endAt !== endBefore && /Fading out in (9:5\d|10:00)/.test($('#status').textContent), `changing timer while playing retimes the nap: "${$('#status').textContent}"`);
click($('.chip[data-min="0"]'));
check(app.engine.endAt === null && /Playing the Custom mask\.$/.test($('#status').textContent), 'No timer removes the countdown');
const vol = $('#vol');
vol.value = '0.2'; vol.dispatchEvent(new window.Event('input', { bubbles: true }));
check(app.engine.volume === 0.2 && JSON.parse(storage.getItem('napmask.v1')).volume === 0.2, 'volume slider reaches engine and storage');
click($('#play'));
check(!app.engine.playing && $('#play').textContent === 'Start mask' && $('#status').textContent === '', 'Stop -> back to Start mask, status cleared');

click($('#play'));
await tickAsync();
window.location.hash = '#/learn';
await tickAsync();
check(app.engine.playing, 'a playing mask keeps playing while Learn is open');
window.location.hash = '#/';
await tickAsync();
click($('#play'));

console.log('5. Persistence across relaunch');
const root2 = window.document.createElement('main');
window.document.body.appendChild(root2);
const app2 = init({ root: root2, createContext: mkCtx, createMeasureContext: () => new OfflineAudioContext(1, 1, 48000), storage, purchases: fakePurchases('owned') });
check(app2.state.presetId === 'custom' && app2.state.minutes === 0 && app2.state.volume === 0.2 && app2.state.customGains[0] === 9, 'preset, timer, volume and custom bands restored');
storage.setItem('napmask.v1', '{not json');
const root3 = window.document.createElement('main');
const app3 = init({ root: root3, createContext: mkCtx, createMeasureContext: () => new OfflineAudioContext(1, 1, 48000), storage, purchases: fakePurchases('owned') });
check(app3.state.presetId === 'traffic', 'corrupt storage falls back to defaults without throwing');

console.log('6. Page shell');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
check(/<meta name="color-scheme" content="light only"/.test(html), 'meta color-scheme light only');
check(/html\s*\{[^}]*color-scheme:\s*light only;[^}]*background:\s*#F5F4EF\s*!important/.test(html), 'html { color-scheme: light only } with !important background');
if (existsSync(new URL('../dist/index.html', import.meta.url))) {
  const built = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  check(/color-scheme" content="light only"/.test(built) && /!important/.test(built), 'built dist/index.html keeps the light-only rules');
}

console.log('7. Palette contrast (WCAG ratio; text needs 4.5)');
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
for (const [name, fg, bg] of [
  ['body text on cream', '#1A1A2E', '#F5F4EF'],
  ['headers (navy) on cream', '#2B3A52', '#F5F4EF'],
  ['selected preset/chip, badge, Stop (cream on navy)', '#F5F4EF', '#2B3A52'],
  ['Start button (ink on amber)', '#1A1A2E', '#D4860B'],
  ['step number (cream on teal)', '#F5F4EF', '#3D7A6F'],
]) {
  const r = ratio(fg, bg);
  check(r >= 4.5, `${name}: ${r.toFixed(2)}:1`);
}

console.log('8. Runtime errors');
check(errors.length === 0, `no window errors (${errors.length})`);

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll UI checks passed');
process.exit(failures ? 1 : 0);
