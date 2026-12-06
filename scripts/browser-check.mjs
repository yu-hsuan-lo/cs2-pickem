// Open the site in headless Chromium and check the pass-chance trend chart, on desktop and phone widths.
// Setup (once, into .tools/, which git ignores):
//   cd .tools/pw && npm install playwright-core@1.49.1 && PLAYWRIGHT_BROWSERS_PATH=$PWD/browsers node node_modules/playwright-core/cli.js install chromium-headless-shell
//   Ubuntu without libasound: put libasound2t64's .deb (from archive.ubuntu.com, check its SHA256 against
//   `apt-cache show libasound2t64`) in .tools/pw/lib and run dpkg-deb -x <deb> x there.
//   Chinese text in screenshots: same for fonts-wqy-microhei into .tools/pw/fonts/x, plus .tools/pw/fonts/fonts.conf
//   (includes /etc/fonts/fonts.conf and that font directory).
// Usage:
//   node scripts/browser-check.mjs <outDir> --state state.json [--history history.json] [--tab s2]   local public/ + data files
//   node scripts/browser-check.mjs <outDir> --live [--tab s2]                                        the deployed site
//   add --lang en|zh and/or --theme light|dark to open the page with that choice saved (public/i18n.js)
// Writes screenshots to <outDir> and prints console errors and what the chart readout showed while hovering.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const tools = path.join(root, '.tools/pw');
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(tools, 'browsers');
const asound = path.join(tools, 'lib/x/usr/lib/x86_64-linux-gnu');
if (fs.existsSync(asound)) process.env.LD_LIBRARY_PATH = [asound, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
const fontsConf = path.join(tools, 'fonts/fonts.conf');
if (fs.existsSync(fontsConf)) process.env.FONTCONFIG_FILE = fontsConf;
const { chromium } = createRequire(path.join(tools, 'package.json'))('playwright-core');

const args = process.argv.slice(2);
const outDir = args[0];
const opt = (k) => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : null; };
const live = args.includes('--live');
const tab = opt('--tab');
const lang = opt('--lang');
const theme = opt('--theme');
if (!outDir || (!live && !opt('--state'))) { console.error('usage: see the top of this file'); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });
const base = live ? 'https://cs2-pickem.yu-hsuan-lo.workers.dev/' : 'https://cs2.local/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp' };

// Chromium ignores the *_PROXY variables; pass the proxy on when there is one (e.g. in a sandbox)
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
const proxyOpt = (() => { // credentials in the URL have to go separately
  if (!live || !proxy) return {};
  const u = new URL(proxy);
  return { proxy: { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username) || undefined, password: decodeURIComponent(u.password) || undefined } };
})();
const browser = await chromium.launch({ chromiumSandbox: false, args: ['--no-sandbox', '--disable-gpu'], ...proxyOpt });
for (const [name, viewport, touch] of [['desktop', { width: 1400, height: 1000 }, false], ['phone', { width: 390, height: 844 }, true]]) {
  // bypassCSP: the site's CSP has no 'unsafe-eval', and Playwright's waitForFunction polls through eval
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: 2, bypassCSP: true });
  await ctx.addInitScript(([l, t]) => {
    try { if (l) localStorage.setItem('lang', l); if (t) localStorage.setItem('theme', t); } catch { /* opaque origin */ }
  }, [lang, theme]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  page.on('response', (r) => { // failed loads by URL; locally the team logos (served by the Worker) are expected to 404
    const u = new URL(r.url());
    if (r.status() >= 400 && !(!live && u.pathname.startsWith('/logos/'))) errors.push(`HTTP ${r.status()} ${u.pathname}`);
  });
  if (!live) {
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== 'https://cs2.local') return route.abort();
      if (u.pathname === '/api/state') return route.fulfill({ contentType: 'application/json', body: fs.readFileSync(opt('--state')) });
      if (u.pathname === '/api/history') {
        const f = opt('--history');
        return f ? route.fulfill({ contentType: 'application/json', body: fs.readFileSync(f) }) : route.fulfill({ status: 404, body: '' });
      }
      const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: types[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    });
  }
  const lines = [`${name}:`];
  const t0 = Date.now();
  await page.goto(base);
  // a quick 10,000-run pass shows first (the stage tabs appear with it), then the 1,000,000-run pass replaces it
  await page.waitForSelector('[data-tab]', { timeout: 60000 });
  lines.push(`  quick pass shown ${((Date.now() - t0) / 1000).toFixed(1)} s after loading`);
  await page.waitForFunction(() => /1,000,000/.test(document.querySelector('#sync')?.textContent || ''), null, { timeout: 180000 })
    .then(() => lines.push(`  full pass shown ${((Date.now() - t0) / 1000).toFixed(1)} s after loading`))
    .catch(() => lines.push('  full pass still running after 3 min'));
  if (tab) await page.click(`[data-tab="${tab}"]`);
  const chart = page.locator('#left .trend-svg');
  try { await chart.waitFor({ timeout: 60000 }); } catch { console.log(`${name}: no trend chart appeared`); }
  // then make sure nothing keeps re-rendering
  const rerenders = await page.evaluate(() => new Promise((done) => {
    let n = 0;
    const mo = new MutationObserver(() => n++);
    mo.observe(document.querySelector('#left'), { childList: true });
    setTimeout(() => { mo.disconnect(); done(n); }, 10000);
  }));
  lines.push(`  #left re-rendered ${rerenders} times in 10 s after loading`);
  if (await chart.count()) {
    await chart.scrollIntoViewIfNeeded();
    lines.push(`  default readout: ${(await page.locator('#left .trend-read').innerText()).replace(/\s+/g, ' ')}`);
    const box = await chart.boundingBox();
    for (const fx of [0.15, 0.5, 0.85]) {
      const x = box.x + box.width * fx, y = box.y + box.height / 2;
      if (touch) await page.touchscreen.tap(x, y); else await page.mouse.move(x, y);
      lines.push(`  ${touch ? 'tap' : 'hover'} at ${Math.round(fx * 100)}%: ${(await page.locator('#left .trend-read').innerText()).replace(/\s+/g, ' ')}`);
      if (fx === 0.5) await page.locator('#left .trend').screenshot({ path: path.join(outDir, `${name}-trend-hover.png`) });
    }
    if (!touch) await page.mouse.move(0, 0);
    await page.locator('#left .trend-list summary').click();
    lines.push(`  list rows: ${await page.locator('#left .trend-list li').count()}`);
    await page.locator('#left .trend').screenshot({ path: path.join(outDir, `${name}-trend.png`) });
  }
  await page.screenshot({ path: path.join(outDir, `${name}-page.png`), fullPage: false });
  lines.push(`  errors: ${errors.length ? errors.join(' | ') : 'none'}`);
  console.log(lines.join('\n'));
  await ctx.close();
}
await browser.close();
