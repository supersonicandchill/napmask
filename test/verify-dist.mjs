// Runs the production bundle from dist/ (not src/) in jsdom and checks it boots.
import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'node:fs';
import { OfflineAudioContext } from 'node-web-audio-api';

const dist = new URL('../dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8').replace(/<script[^>]*><\/script>/, '').replace(/<link rel="stylesheet"[^>]*>/, '');
const js = readFileSync(new URL('assets/' + readdirSync(new URL('assets/', dist)).find((f) => f.endsWith('.js')), dist), 'utf8');
const errors = [];
const dom = new JSDOM(html, { url: 'http://localhost/', pretendToBeVisual: true, runScripts: 'outside-only' });
const w = dom.window;
w.addEventListener('error', (e) => errors.push(e.message));
w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true });
class AC extends OfflineAudioContext { constructor() { super(2, 48000 * 5, 48000); this.resume = async () => {}; } }
w.AudioContext = AC;
w.OfflineAudioContext = OfflineAudioContext;
// jsdom evaluates the bundle in its own realm; hand it Node's typed arrays so the
// native audio library accepts them (a real browser has a single realm).
w.Float32Array = Float32Array;
// the bundle is an ES module with no exports; run it as a classic script
// import.meta.url only appears in the plugin's lazy-loaded browser fallback, which jsdom's classic-script eval cannot parse.
w.eval(js.replace(/export\s*\{[^}]*\};?\s*$/, '').replace(/import\.meta\.url/g, '"http://localhost/"'));
await new Promise((r) => setTimeout(r, 50));
const doc = w.document;
let bad = 0;
const check = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) bad++; };
check(doc.querySelectorAll('.preset').length === 2, 'production bundle renders 2 presets (Traffic + Custom)');
check(doc.querySelector('#detail canvas') && doc.querySelector('.preset[aria-pressed="true"]'), 'detail panel and selection present');
doc.querySelector('#play').click();
await new Promise((r) => setTimeout(r, 80));
check(doc.querySelector('#play').textContent === 'Stop', 'Start works in the production bundle');
doc.querySelector('#play').click();
check(errors.length === 0, `no runtime errors (${errors.join('; ')})`);

// Icons: every file the page links to must exist in dist, and the source icon must be
// exactly 1024x1024 with no alpha channel (the App Store rejects an alpha channel).
const links = [...doc.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map((l) => l.getAttribute('href'));
check(links.length === 3, `index.html links 3 icons (found ${links.length})`);
for (const href of links) {
  let ok = false;
  try { ok = readFileSync(new URL(href.replace(/^\//, ''), dist)).subarray(1, 4).toString() === 'PNG'; } catch { /* missing */ }
  check(ok, `dist has a PNG at ${href}`);
}
// Purchases: the bundle must use the plugin's global (not bundle the plugin) and carry the product id.
check(js.includes('com.grumpypotato.napmask.unlock') && js.includes('CdvPurchase'), 'bundle references the product id and the CdvPurchase global');
check(!js.includes('cordova-plugin-purchase') && js.length < 120000, `the plugin itself is not bundled into the app (${js.length} bytes)`);
check(!!doc.querySelector('#gate') && doc.querySelector('#listen').hidden === false && doc.querySelector('#listen').dataset.locked === 'false' && !doc.querySelector('#gate [data-act="unlock"]') && !doc.querySelector('.preset .p-lock'), 'in a plain browser (the GitHub Pages build) nothing is locked and there is no purchase UI');
const icon = readFileSync(new URL('../resources/icon-1024.png', import.meta.url));
check(icon.readUInt32BE(16) === 1024 && icon.readUInt32BE(20) === 1024, 'resources/icon-1024.png is 1024x1024');
check(icon[25] !== 4 && icon[25] !== 6, 'resources/icon-1024.png has no alpha channel');
console.log(bad ? `\n${bad} FAILURE(S)` : '\nProduction bundle checks passed');
process.exit(bad ? 1 : 0);
