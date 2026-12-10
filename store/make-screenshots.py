# Renders the real production build in headless Chromium at App Store sizes.
# Needs: npm run build, then `npx vite preview --port 4173`. Output: store/screenshots/
import json, sys
from playwright.sync_api import sync_playwright

URL = 'http://localhost:4173/'
STUB = """
(() => {
  window.cordova = { require: () => ({ onDeviceReady: { state: 2 } }) };
  const chain = { productUpdated() { return chain; }, receiptUpdated() { return chain; }, approved() { return chain; } };
  const prod = { pricing: { price: '$4.99' }, getOffer: () => ({}) };
  window.CdvPurchase = {
    Platform: { APPLE_APPSTORE: 'ios-appstore' }, ProductType: { NON_CONSUMABLE: 'non consumable' }, ErrorCode: { PAYMENT_CANCELLED: 6777006 },
    store: { register() {}, when: () => chain, error() {}, initialize: () => Promise.resolve([]), get: () => prod, owned: () => false, order: async () => null, restorePurchases: async () => null },
  };
})();
"""
FC = [50,63,80,100,125,160,200,250,315,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000,10000]
MEASURED = {'fc': FC, 'db': [-24 - (0.0022*f if f < 2000 else 4.4 + 0.004*(f-2000)) + (9 if 100 <= f <= 400 else 0) for f in FC], 'gains': [4,5,6,0,-3,-6,-8,-9], 'base': 'pink', 'seconds': 14, 'mode': 'steady'}
SAFE_TOP = 'body{padding-top:var(--sim-top,0px) !important}'

def state(owned, preset, measured=False, custom=None):
    s = {'presetId': preset, 'minutes': 60, 'volume': 0.45, 'customGains': custom or [0,0,0,0,0], 'measured': MEASURED if measured else None}
    return s

def shot(browser, name, w, h, scale, top, owned, st, actions=None, anchor=None):
    ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=scale, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    ls = {'napmask.v1': json.dumps(st)}
    if owned: ls['napmask.owned.v1'] = '1'
    page.add_init_script(STUB)
    page.add_init_script('for (const [k,v] of Object.entries(%s)) localStorage.setItem(k, v);' % json.dumps(ls))
    page.goto(URL)
    page.add_style_tag(content=f'body{{padding-top:{top}px !important}}')
    page.wait_for_timeout(700)
    for a in (actions or []):
        a(page)
    page.wait_for_timeout(500)
    if anchor:
        ok = page.evaluate('''([a, top]) => {
          const els = [...document.querySelectorAll('h2,h3')];
          const el = a.startsWith('#') ? document.querySelector(a) : els.find((e) => e.textContent.trim().startsWith(a));
          if (!el) return false;
          window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - top - 12);
          return true;
        }''', [anchor, top])
        if not ok: print('ANCHOR NOT FOUND', name, anchor)
    page.wait_for_timeout(300)
    page.screenshot(path=f'store/screenshots/{name}.png')
    if errs: print('PAGE ERRORS', name, errs)
    ctx.close()

def click(sel):
    return lambda p: p.click(sel)

with sync_playwright() as pw:
    b = pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    # iPhone 6.9" = 1320x2868 -> 440x956 css px @3x; iPad 13" = 2064x2752 -> 1032x1376 css px @2x
    for dev, (w, h, sc, top) in {'iphone': (440, 956, 3, 54), 'ipad': (1032, 1376, 2, 24)}.items():
        shot(b, f'{dev}-1-pick-your-noise', w, h, sc, top, False, state(False, 'traffic'), anchor="What's the noise?")
        shot(b, f'{dev}-2-mask-shape', w, h, sc, top, False, state(False, 'traffic'), [click('.preset[data-id="traffic"]')], anchor='#detail h3')
        shot(b, f'{dev}-3-timer-and-start', w, h, sc, top, False, state(False, 'traffic'), [click('.preset[data-id="traffic"]'), click('#play')], anchor='How long is your nap?')
        shot(b, f'{dev}-4-custom', w, h, sc, top, True, state(True, 'custom', custom=[6,2,-4,-8,3]), [click('.preset[data-id="custom"]')], anchor='#detail h3')
        shot(b, f'{dev}-5-your-room', w, h, sc, top, True, state(True, 'measured', measured=True), [click('.preset[data-id="measured"]')], anchor='#detail h3')
        shot(b, f'{dev}-6-unlock', w, h, sc, top, False, state(False, 'traffic'), [click('.preset[data-id="custom"]')])
    b.close()
print('done')
