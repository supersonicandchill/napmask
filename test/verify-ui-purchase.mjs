// The one-time unlock in the UI: free presets, Custom and room measurement locked
// until purchased, restore always reachable, every purchase state drawn correctly.
// Real src/main.js in jsdom; the purchases controller is a fake that these tests drive.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { OfflineAudioContext } from 'node-web-audio-api';
import { fakePurchases } from './fake-purchases.mjs';

let failures = 0;
const check = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const errors = [];
const dom = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/<script[^>]*><\/script>/, ''), { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
window.__NAPMASK_TEST__ = true;
window.addEventListener('error', (e) => errors.push(e.message));
globalThis.window = window;
globalThis.document = window.document;
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true });
const { init } = await import('../src/main.js');

const mkCtx = () => { const c = new OfflineAudioContext(2, 48000 * 10, 48000); c.resume = async () => {}; c.suspend = async () => {}; return c; };
const storage = window.localStorage;
const fc = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000];
const measured = { fc, db: fc.map((f) => -30 - 0.003 * f), gains: [0, 0, 0, 0, 0, 0, 0, 0], base: 'pink', seconds: 12, mode: 'steady' };
let opened = 0;
const launch = (state, { stored = null, price } = {}) => {
  storage.clear();
  if (stored) storage.setItem('napmask.v1', JSON.stringify(stored));
  const purchases = fakePurchases(state, price);
  const root = window.document.createElement('main');
  window.document.body.appendChild(root);
  const app = init({ root, createContext: mkCtx, createMeasureContext: () => new OfflineAudioContext(1, 1, 48000), createRenderContext: (s) => new OfflineAudioContext(2, Math.floor(s * 48000), 48000), openSource: async () => { opened++; throw Object.assign(new Error('no mic in test'), { name: 'NotAllowedError' }); }, storage, purchases });
  const $ = (s) => root.querySelector(s);
  const $$ = (s) => [...root.querySelectorAll(s)];
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  return { root, app, purchases, $, $$, click };
};
const vis = (el) => !!el && !el.hidden && !el.closest('[hidden]');

console.log('1. Boot');
let u = launch('locked');
check(u.purchases.startCalls === 1, 'purchases.start() is actually called once at boot (not just defined)');
check(typeof u.purchases.onChange === 'function' && u.purchases.onChange !== (() => {}), 'the UI installed its change handler');

console.log('2. Locked: what is free and what is not');
const freeIds = u.$$('.preset').map((b) => b.dataset.id).filter((id) => id !== 'custom');
check(freeIds.length === 1 && u.$$('.preset .p-lock').length === 1 && u.$('.preset[data-id="custom"] .p-lock')?.textContent === 'Needs unlock', 'only the Custom tile is marked "Needs unlock"');
check(vis(u.$('#listen')) && u.$('#listen').dataset.locked === 'true', 'Measure is visible and marked as needing the unlock (not hidden)');
check(!vis(u.$('#sheet')), 'the unlock popup is closed at launch');
const gate = u.$('#gate').textContent;
check(gate.includes('Unlock for $3.99') && gate.includes('Free:') && gate.includes('Custom sliders and room measurement') && /No subscription/.test(gate), `measure card states what is free, what the unlock covers, and the price ("${gate.slice(0, 60)}…")`);
check(!!u.$('#gate [data-act="restore"]'), 'Restore purchase is on screen');
u.click(u.$('#gate [data-act="unlock"]'));
check(u.purchases.buyCalls === 1, 'tapping Unlock asks the store to start the purchase');
u.click(u.$('#gate [data-act="restore"]'));
check(u.purchases.restoreCalls === 1, 'tapping Restore asks the store to restore');

console.log('3. Locked: free presets still work');
u.click(u.$('.preset[data-id="traffic"]'));
u.click(u.$('#play'));
await sleep(50);
check(u.app.engine.playing && u.app.engine.presetId === 'traffic', 'the free preset plays normally');
u.click(u.$('.preset[data-id="custom"]'));
check(u.app.engine.playing && u.app.engine.presetId === 'traffic', 'selecting locked Custom while playing does NOT switch the sound');
check(u.$('.preset[aria-pressed="true"]').dataset.id === 'custom' && u.$('#detail h3').textContent.includes('Custom'), 'but the Custom tile is selected and its panel is shown');
check(!u.$('#detail #sliders') && vis(u.$('#detail [data-act="unlock"]')) && u.$('#detail .lockbox').textContent.includes('Unlock for $3.99'), 'panel shows the unlock instead of sliders');
u.click(u.$('#detail [data-act="unlock"]'));
check(u.purchases.buyCalls === 2, 'Unlock in the Custom panel also starts the purchase');
u.click(u.$('#play'));
check(!u.app.engine.playing, 'Stop works');
u.click(u.$('#play'));
await sleep(30);
check(!u.app.engine.playing && /needs the one-time unlock/.test(u.$('#status').textContent), `Start on locked Custom does not play ("${u.$('#status').textContent}")`);

console.log('4. Locked: tapping Measure opens the unlock popup, never the microphone');
u.click(u.$('#sheet-close'));
const before = opened;
u.click(u.$('#listen'));
await sleep(30);
check(opened === before, 'tapping Measure while locked never opens the microphone');
check(vis(u.$('#sheet')) && !!u.$('#sheet [data-act="unlock"]') && u.$('#sheet').textContent.includes('Unlock for $3.99'), 'it opens the popup with the price and an Unlock button');
check(/Custom/.test(u.$('#sheet').textContent) && /Measure your space/.test(u.$('#sheet').textContent) && /No|no subscription/.test(u.$('#sheet').textContent), 'the popup says what the unlock covers and that there is no subscription');
const buys = u.purchases.buyCalls;
u.click(u.$('#sheet [data-act="unlock"]'));
check(u.purchases.buyCalls === buys + 1, 'Unlock in the popup starts the purchase');
check(!!u.$('#sheet [data-act="restore"]'), 'Restore purchase is in the popup too');
u.click(u.$('#sheet-close'));
check(!vis(u.$('#sheet')), '"Not now" closes the popup');
u.click(u.$('.preset[data-id="custom"]'));
check(vis(u.$('#sheet')), 'tapping the locked Custom tile opens the popup');
u.click(u.$('#sheet-close'));
u.click(u.$('.preset[data-id="traffic"]'));
check(!vis(u.$('#sheet')), 'tapping a free mask does not open the popup');
u.click(u.$('.preset[data-id="custom"]'));
u.click(u.$('#sheet-close'));
u.click(u.$('#play'));
await sleep(30);
check(vis(u.$('#sheet')), 'Start on a locked mask opens the popup too');

console.log('5. Unlocking redraws everything');
u.purchases.set({ state: 'owned', message: '' });
check(vis(u.$('#listen')) && u.$('#listen').dataset.locked === 'false' && u.$('#gate').textContent === '' && !u.$('.preset .p-lock'), 'Measure unmarked, gate empties, tag removed');
check(!vis(u.$('#sheet')), 'an open popup closes by itself once the purchase goes through');
check(!!u.$('#detail #sliders') && !u.$('#detail .lockbox'), 'Custom panel now shows its sliders');
check(u.app.engine.presetId === 'custom', 'the selected Custom is now what the engine will play');
u.click(u.$('#play'));
await sleep(50);
check(u.app.engine.playing && u.app.engine.presetId === 'custom', 'Start plays Custom after the unlock');
u.click(u.$('#play'));

console.log('6. Other states');
u = launch('checking');
check(vis(u.$('#listen')) && u.$('#gate').textContent.includes('Checking') && !u.$('#gate [data-act="unlock"]'), 'checking: says it is checking, no Unlock button yet');
u.click(u.$('#listen'));
check(vis(u.$('#sheet')) && u.$('#sheet').textContent.includes('Checking'), 'checking: tapping Measure opens the popup, which says it is checking');
u = launch('unavailable');
u.purchases.set({ message: 'The App Store did not respond.' });
check(u.$('#gate').textContent.includes('The App Store did not respond.') && !!u.$('#gate [data-act="retry"]') && vis(u.$('#listen')), 'unavailable: shows the reason and Try again');
u.click(u.$('#listen'));
check(vis(u.$('#sheet')) && u.$('#sheet').textContent.includes('The App Store did not respond.') && !!u.$('#sheet [data-act="retry"]') && !u.$('#sheet [data-act="unlock"]'), 'unavailable: tapping Measure opens a popup that explains why and offers Try again');
u.click(u.$('#gate [data-act="retry"]'));
check(u.purchases.startCalls === 2, 'Try again calls start() again');
u = launch('locked');
u.purchases.set({ busy: true });
check(u.$('#gate [data-act="unlock"]').disabled && u.$('#gate [data-act="restore"]').disabled, 'while a purchase is in progress both buttons are disabled');
u.purchases.set({ busy: false, message: 'No earlier purchase was found for this Apple ID.' });
check(u.$('#gate .gate-msg').textContent.includes('No earlier purchase'), 'a restore message is shown');
u.purchases.set({ message: '<img src=x onerror=alert(1)>' });
check(!u.$('#gate img') && u.$('#gate').textContent.includes('<img'), 'store messages are escaped, not injected as HTML');
u = launch('locked', { price: '€3,99' });
check(u.$('#gate [data-act="unlock"]').textContent === 'Unlock for €3,99', 'price is shown exactly as the store gives it (localized)');

console.log('7. Locked with a saved measurement');
u = launch('locked', { stored: { presetId: 'traffic', minutes: 20, volume: 0.5, customGains: [0, 0, 0, 0, 0], measured } });
check(!!u.$('.preset[data-id="measured"]'), '"Your room" tile is there');
u.click(u.$('.preset[data-id="measured"]'));
check(u.$('#detail h3').textContent.includes('Your room') && vis(u.$('#detail [data-act="unlock"]')), 'its panel asks for the unlock');
u.click(u.$('#play'));
await sleep(30);
check(!u.app.engine.playing, 'it does not play while locked');
check(vis(u.$('#del-measure')), 'Delete saved measurement is still available while locked');
u.click(u.$('#del-measure'));
check(!u.$('.preset[data-id="measured"]') && JSON.parse(storage.getItem('napmask.v1')).measured === null, 'delete works while locked');
check(u.$('.preset[aria-pressed="true"]') && u.$('.preset[aria-pressed="true"]').dataset.id !== 'measured', 'selection moved off the deleted measurement');

console.log('8. Remembered selection while locked');
u = launch('locked', { stored: { presetId: 'custom', minutes: 20, volume: 0.5, customGains: [0, 0, 0, 0, 0], measured: null } });
u.click(u.$('#play'));
await sleep(30);
check(!u.app.engine.playing, 'relaunching on Custom while locked does not play it');
u.click(u.$('.preset[data-id="traffic"]'));
u.click(u.$('#play'));
await sleep(50);
check(u.app.engine.playing && u.app.engine.presetId === 'traffic', 'picking a free preset then Start works');
u.click(u.$('#play'));

console.log('8b. A removed preset saved by an earlier build');
for (const old of ['birds', 'knock', 'voices', 'thumps', 'general']) {
  u = launch('locked', { stored: { presetId: old, minutes: 20, volume: 0.5, customGains: [0, 0, 0, 0, 0], measured: null } });
  const sel = u.$('.preset[aria-pressed="true"]');
  check(!!sel && sel.dataset.id === 'traffic' && u.app.engine.presetId === 'traffic', `saved "${old}" opens on Traffic`);
  u.click(u.$('#play'));
  await sleep(40);
  check(u.app.engine.playing && u.app.engine.presetId === 'traffic', `...and plays Traffic (${old})`);
  u.click(u.$('#play'));
}

console.log('9. Runtime errors');
check(errors.length === 0, `no window errors (${errors.join('; ')})`);
console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll unlock UI checks passed');
process.exit(failures ? 1 : 0);
