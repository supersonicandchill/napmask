// One-time unlock (non-consumable in-app purchase) for Custom and room measurement.
//
// Uses the `CdvPurchase` global that cordova-plugin-purchase puts on `window`
// (it is not imported as a module). Nothing touches the store until the native
// side reports `deviceready`.
//
// The plugin's own docs warn that without receipt validation `store.owned()` can
// read false after launch, so the app remembers a confirmed purchase in storage.
// That is a convenience cache, not copy protection: someone with a debugger on
// their own phone can set it. For a one-time unlock at this price that is accepted.
//
// The price is never hard-coded. It is set in App Store Connect and shown here
// exactly as the store reports it (localized).

export const PRODUCT_ID = 'com.grumpypotato.napmask.unlock';
export const OWNED_KEY = 'napmask.owned.v1';

// 'checking'    waiting for the store
// 'locked'      store answered, not purchased
// 'owned'       purchased (or restored)
// 'unavailable' no store here, or it could not be reached / the product did not load
// `webFree`: when true and the page is NOT running inside the iOS app (no Capacitor native shell, no cordova), the
// unlock is treated as owned and no store is touched. That is the free test build on GitHub Pages. The App Store
// build always runs inside the native shell, so it always goes through the store. The real page turns this on; tests leave it off.
// `platformName` and `registerExtra` exist so tests can run the real plugin against its built-in
// test store; the app always uses the defaults (the App Store).
export function createPurchases({ win = globalThis.window, doc = globalThis.document, storage = null, productId = PRODUCT_ID, readyTimeoutMs = 8000, platformName = 'APPLE_APPSTORE', registerExtra = {}, webFree = false } = {}) {
  const inNativeShell = () => {
    try { return !!(win && ((win.Capacitor && typeof win.Capacitor.isNativePlatform === 'function' && win.Capacitor.isNativePlatform()) || win.cordova)); } catch { return false; }
  };
  const freeHere = webFree && !inNativeShell();
  const read = () => { try { return !!storage && storage.getItem(OWNED_KEY) === '1'; } catch { return false; } };
  const remember = () => { try { storage && storage.setItem(OWNED_KEY, '1'); } catch { /* storage unavailable */ } };

  const c = {
    state: freeHere || read() ? 'owned' : 'checking',
    free: freeHere, // true on the free web build: nothing to buy, nothing remembered
    price: null,
    message: '', // last thing worth telling the person
    diag: '', // what the page saw when the store was unavailable (small print)
    busy: false,
    onChange: () => {},
    started: false,
  };
  const set = (patch) => { Object.assign(c, patch); try { c.onChange(c); } catch { /* UI errors must not break the store */ } };

  // Diagnostics shown only when the store is unavailable, so a failure on a real phone says what the page
  // actually saw. `seen` collects script load failures and page errors.
  const seen = [];
  try {
    if (win && win.addEventListener) {
      win.addEventListener('error', (e) => {
        const t = e && e.target;
        const what = t && t.tagName === 'SCRIPT' ? `script failed: ${String(t.src || '').split('/').slice(-2).join('/')}` : `error: ${e && e.message ? e.message : 'unknown'}`;
        if (seen.length < 3) seen.push(what.slice(0, 90));
      }, true);
    }
  } catch { /* diagnostics must never break purchases */ }

  let CP = null;
  let store = null;
  let timer = null;
  let initialized = false;
  let wired = false;

  const platform = () => CP.Platform[platformName];

  function refresh() {
    if (!store) return;
    const product = store.get(productId, platform());
    const price = product && product.pricing && product.pricing.price ? product.pricing.price : null;
    let owned = false;
    try { owned = !!store.owned(productId); } catch { /* not ready yet */ }
    if (owned) remember();
    if (owned || read()) { set({ state: 'owned', price: price || c.price, message: '' }); return; }
    if (!initialized) return;
    if (product && price) set({ state: 'locked', price });
    else set({ state: 'unavailable', price: null, message: 'The App Store did not return the unlock. Check your connection and try again.', diag: diag() });
  }

  function onApproved(tx) {
    const mine = !tx.products || tx.products.some((p) => p.id === productId);
    if (!mine) return;
    remember();
    set({ state: 'owned', busy: false, message: '' });
    // Nothing is delivered from a server, so the purchase can be finished right away.
    try { const r = tx.finish(); if (r && r.catch) r.catch(() => {}); } catch { /* already finished */ }
  }

  function onError(err) {
    if (!err) return;
    if (CP && err.code === CP.ErrorCode.PAYMENT_CANCELLED) { set({ busy: false, message: '' }); return; }
    set({ busy: false, message: `That did not go through: ${err.message || 'unknown error'}.` });
  }

  function go() {
    if (timer) { clearTimeout(timer); timer = null; }
    CP = win && win.CdvPurchase;
    if (!CP || !CP.store) { fail('Purchases are not available here.'); return; }
    store = CP.store;
    try {
      if (!wired) { // a retry after a failure must not stack a second set of handlers
        store.register([{ id: productId, type: CP.ProductType.NON_CONSUMABLE, platform: platform(), ...registerExtra }]);
        store.when()
          .productUpdated(() => refresh())
          .receiptUpdated(() => refresh())
          .approved(onApproved);
        store.error(onError);
        wired = true;
      }
      Promise.resolve(store.initialize([platform()])).then((errs) => {
        initialized = true;
        if (Array.isArray(errs) && errs.length && !read()) { onError(errs[0]); }
        refresh();
      }).catch((e) => fail(`Could not reach the App Store: ${e && e.message ? e.message : 'unknown error'}.`));
    } catch (e) {
      fail(`Could not start purchases: ${e && e.message ? e.message : 'unknown error'}.`);
    }
  }

  function diag() {
    let ready = 'no';
    try { ready = deviceIsReady() ? 'yes' : 'no'; } catch { /* ignore */ }
    const yn = (v) => (v ? 'yes' : 'no');
    const parts = [`cordova ${yn(win && win.cordova)}`, `store ${yn(win && win.CdvPurchase && win.CdvPurchase.store)}`, `ready ${ready}`, `init ${yn(initialized)}`];
    if (seen.length) parts.push(seen.join('; '));
    return parts.join(', ');
  }

  function fail(msg) {
    if (read()) { set({ state: 'owned', message: '' }); return; } // a remembered purchase still counts offline
    set({ state: 'unavailable', price: null, message: msg, diag: diag() });
  }

  function deviceIsReady() {
    try { return win.cordova.require('cordova/channel').onDeviceReady.state === 2; } catch { return false; }
  }

  c.start = () => {
    if (freeHere) { c.started = true; return; } // free web build: never touch a store
    if (c.started && c.state !== 'unavailable') return;
    c.started = true;
    if (c.state !== 'owned') set({ state: 'checking', message: '' });
    if (!win || !win.cordova) { fail('Purchases are not available here.'); return; }
    if (deviceIsReady()) { go(); return; }
    doc.addEventListener('deviceready', go, { once: true });
    timer = setTimeout(() => { doc.removeEventListener('deviceready', go); fail('The App Store did not respond.'); }, readyTimeoutMs);
  };

  c.buy = async () => {
    if (c.busy || c.state !== 'locked') return;
    const product = store && store.get(productId, platform());
    const offer = product && product.getOffer();
    if (!offer) { set({ message: 'The unlock is not loaded yet. Try again in a moment.' }); return; }
    set({ busy: true, message: '' });
    try {
      const err = await store.order(offer);
      if (err) onError(err);
      else if (c.state !== 'owned') set({ busy: false }); // the dialog is closed; `approved` will flip the state
    } catch (e) {
      onError({ code: -1, message: e && e.message });
    }
  };

  c.restore = async () => {
    if (c.busy || !store) return;
    set({ busy: true, message: '' });
    try {
      const err = await store.restorePurchases();
      if (err) { onError(err); return; }
      refresh();
      if (c.state !== 'owned') set({ busy: false, message: 'No earlier purchase was found for this Apple ID.' });
      else set({ busy: false });
    } catch (e) {
      onError({ code: -1, message: e && e.message });
    }
  };

  return c;
}
