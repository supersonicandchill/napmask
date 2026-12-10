// A stand-in for the purchases controller, for UI tests. The controller's real logic
// is tested against the real plugin in verify-purchases.mjs; this only lets the UI
// tests put the app into each state.
export function fakePurchases(state = 'owned', price = '$3.99') {
  const c = {
    state, price, message: '', busy: false, onChange: () => {},
    startCalls: 0, buyCalls: 0, restoreCalls: 0,
    start() { c.startCalls++; },
    async buy() { c.buyCalls++; },
    async restore() { c.restoreCalls++; },
    set(patch) { Object.assign(c, patch); c.onChange(c); },
  };
  return c;
}
