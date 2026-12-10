// Runs src/purchases.js against the REAL cordova-plugin-purchase (its built-in
// test store, which uses the plugin's own order / approval / receipt logic), not a
// hand-written mock. What this cannot prove: Apple's StoreKit, App Store Connect
// product setup, or the native iOS bridge. Those need a real device.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { createPurchases, OWNED_KEY, PRODUCT_ID } from '../src/purchases.js';

const STORE_JS = readFileSync(new URL('../node_modules/cordova-plugin-purchase/www/store.js', import.meta.url), 'utf8');
let failures = 0;
const check = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, ms = 4000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await sleep(10); return cond(); };

const TEST_PRICE = { price: '$3.99', currency: 'USD', priceMicros: 3990000 };
const mem = () => { const d = {}; return { getItem: (k) => (k in d ? d[k] : null), setItem: (k, v) => { d[k] = String(v); }, data: d }; };

// A fresh window with the real plugin loaded (a new plugin instance per world).
function world({ cordova = true, deviceReady = true, cached = false, withPlugin = true, timeout = 8000 } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window;
  w.answer = 'Y';
  w.prompt = () => w.answer; // the test store asks "Y to confirm, E to fail, anything else cancels"
  if (withPlugin) w.eval(STORE_JS);
  if (cordova) w.cordova = { require: () => ({ onDeviceReady: { state: deviceReady ? 2 : 1 } }) };
  const storage = mem();
  if (cached) storage.setItem(OWNED_KEY, '1');
  const p = createPurchases({ win: w, doc: w.document, storage, readyTimeoutMs: timeout, platformName: 'TEST', registerExtra: { title: 'Unlock', description: 'Custom and room measurement', pricing: TEST_PRICE } });
  const changes = [];
  p.onChange = (c) => changes.push(c.state);
  return { w, p, storage, changes };
}

console.log('1. No store available');
let x = world({ cordova: false });
x.p.start();
check(x.p.state === 'unavailable' && /not available/.test(x.p.message), `no cordova -> unavailable ("${x.p.message}")`);
x = world({ cordova: false, cached: true });
check(x.p.state === 'owned', 'a remembered purchase is owned immediately, before any store call');
x.p.start();
check(x.p.state === 'owned', 'and stays owned when there is no store (offline / browser)');
x = world({ cordova: true, withPlugin: false });
x.p.start();
check(x.p.state === 'unavailable', 'cordova present but the plugin global missing -> unavailable, no throw');

console.log('1b. Free web build versus the iOS app');
{
  const mk = (extra, winProps = {}) => {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
    Object.assign(dom.window, winProps);
    return createPurchases({ win: dom.window, doc: dom.window.document, storage: mem(), readyTimeoutMs: 50, ...extra });
  };
  let p = mk({ webFree: true });
  p.start();
  check(p.state === 'owned' && p.free === true && p.started, 'plain browser + webFree: owned immediately, flagged free, no store');
  check(p.diag === '' && !p.busy, 'and nothing was attempted (no diagnostics, not busy)');
  p = mk({ webFree: false });
  p.start();
  check(p.state === 'unavailable' && p.free === false, 'plain browser without webFree (the tests, and any other host): still goes through the store path');
  p = mk({ webFree: true }, { cordova: {} });
  check(p.state === 'checking' && p.free === false, 'inside the iOS app (cordova present): NOT free, waits for the store');
  p = mk({ webFree: true }, { Capacitor: { isNativePlatform: () => true } });
  check(p.state === 'checking' && p.free === false, 'inside the iOS app (Capacitor native): NOT free, waits for the store');
  p = mk({ webFree: true }, { Capacitor: { isNativePlatform: () => false } });
  check(p.state === 'owned' && p.free === true, 'Capacitor present but running on the web: free');
  p = mk({ webFree: true }, { Capacitor: { isNativePlatform: () => { throw new Error('boom'); } } });
  check(p.state === 'owned', 'a throwing Capacitor check does not crash (treated as web)');
  const m2 = mem();
  const dom2 = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const pf = createPurchases({ win: dom2.window, doc: dom2.window.document, storage: m2, webFree: true });
  pf.start();
  check(m2.getItem(OWNED_KEY) === null, 'the free web build never writes the "owned" flag, so a later App Store install is not pre-unlocked by it');
}

console.log('2. Waits for deviceready');
x = world({ deviceReady: false });
x.p.start();
await sleep(50);
check(x.p.state === 'checking' && !x.w.CdvPurchase.store.isReady, 'before deviceready: still checking, store not initialized');
x.w.document.dispatchEvent(new x.w.Event('deviceready'));
check(await waitFor(() => x.p.state === 'locked'), 'after deviceready: store initialized -> locked');
check(x.p.price === '$3.99', `price comes from the store, not the app (${x.p.price})`);
x = world({ deviceReady: false, timeout: 60 });
x.p.start();
check(await waitFor(() => x.p.state === 'unavailable'), `deviceready never fires -> unavailable after the timeout ("${x.p.message}")`);

console.log('3. Purchase paths (real plugin logic)');
x = world();
x.p.start();
check(await waitFor(() => x.p.state === 'locked'), 'starts locked with the price loaded');
x.w.answer = 'N';
await x.p.buy();
check(x.p.state === 'locked' && x.p.message === '' && !x.p.busy, 'cancelled: stays locked, no error shown, not busy');
x.w.answer = 'E';
await x.p.buy();
check(x.p.state === 'locked' && /^That did not go through/.test(x.p.message) && !x.p.busy, `failed: stays locked, tells the person ("${x.p.message}")`);
check(x.storage.getItem(OWNED_KEY) === null, 'nothing remembered after a cancel or failure');
x.w.answer = 'Y';
await x.p.buy();
check(await waitFor(() => x.p.state === 'owned'), 'confirmed: becomes owned');
check(x.storage.getItem(OWNED_KEY) === '1', 'ownership is remembered in storage');
const prod = x.w.CdvPurchase.store.get(PRODUCT_ID, x.w.CdvPurchase.Platform.TEST);
check(await waitFor(() => x.w.CdvPurchase.store.owned(PRODUCT_ID)), 'the plugin itself also reports the product owned');
const tx = x.w.CdvPurchase.store.findInLocalReceipts(prod);
check(await waitFor(() => tx.state === 'finished'), `the transaction was finished (state "${tx.state}")`);
check(x.p.message === '' && !x.p.busy, 'no leftover message, not busy');

console.log('4. Relaunch');
const saved = x.storage;
const w2 = world({ cached: true });
check(w2.p.state === 'owned', 'relaunch with a remembered purchase is owned at once');
w2.p.start();
check(await waitFor(() => w2.w.CdvPurchase.store.isReady), 'store still initializes in the background');
check(w2.p.state === 'owned', 'and the state does not flicker back to locked');
void saved;

console.log('5. Restore');
x = world();
x.p.start();
await waitFor(() => x.p.state === 'locked');
await x.p.restore();
check(x.p.state === 'locked' && /No earlier purchase/.test(x.p.message) && !x.p.busy, `nothing to restore -> says so ("${x.p.message}")`);

console.log('6. Retry does not stack handlers');
{
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window;
  w.answer = 'Y'; w.prompt = () => w.answer;
  w.eval(STORE_JS);
  w.cordova = { require: () => ({ onDeviceReady: { state: 2 } }) };
  const st = w.CdvPurchase.store;
  const counts = { register: 0, when: 0, error: 0, init: 0 };
  const origReg = st.register.bind(st), origWhen = st.when.bind(st), origErr = st.error.bind(st), origInit = st.initialize.bind(st);
  st.register = (...a) => { counts.register++; return origReg(...a); };
  st.when = (...a) => { counts.when++; return origWhen(...a); };
  st.error = (...a) => { counts.error++; return origErr(...a); };
  st.initialize = (...a) => { counts.init++; return counts.init === 1 ? Promise.reject(new Error('offline')) : origInit(...a); };
  const storage = mem();
  const p = createPurchases({ win: w, doc: w.document, storage, platformName: 'TEST', registerExtra: { title: 'Unlock', description: 'x', pricing: TEST_PRICE } });
  p.start();
  check(await waitFor(() => p.state === 'unavailable'), `first start fails -> unavailable ("${p.message}")`);
  p.start();
  check(await waitFor(() => p.state === 'locked'), 'Try again -> locked');
  check(counts.register === 1 && counts.when === 1 && counts.error === 1 && counts.init === 2, `handlers registered once, initialize called twice (${JSON.stringify(counts)})`);
}

console.log('7. UI hook is called');
x = world();
check(x.changes.length === 0, 'no change events before start');
x.p.start();
await waitFor(() => x.p.state === 'locked');
check(x.changes.includes('checking') && x.changes.includes('locked'), `onChange saw: ${[...new Set(x.changes)].join(' -> ')}`);

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll purchase checks passed');
process.exit(failures ? 1 : 0);
