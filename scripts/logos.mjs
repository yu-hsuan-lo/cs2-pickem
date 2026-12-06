// Team logos: D1 (table logos) is the source the site serves; team_logo/<key>.png in the repo is a full copy of it.
// Both are 128x128 PNGs named by team key (logoKey in public/app.js, e.g. 'Team Vitality' -> vitality).
// Works through the site's own endpoints, the same way the admin page does:
//   node scripts/logos.mjs export          D1 -> team_logo/ (writes every logo, removes <key>.png files D1 no longer has)
//   node scripts/logos.mjs check           compare team_logo/ with D1 without changing anything (exit 1 if they differ)
//   node scripts/logos.mjs import [key…]   team_logo/ -> D1, only the files that differ from D1 (or the keys given);
//                                          needs ADMIN_PASSWORD (environment or .dev.vars); posts /api/admin/logo
// --base <url> picks another site (default https://cs2-pickem.yu-hsuan-lo.workers.dev, e.g. http://localhost:8787 for npm run dev).
// Behind a proxy (the WSL sandbox) run it with NODE_USE_ENV_PROXY=1.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const dir = path.join(root, 'team_logo');
const args = process.argv.slice(2);
const bi = args.indexOf('--base');
const base = (bi >= 0 ? args.splice(bi, 2)[1] : 'https://cs2-pickem.yu-hsuan-lo.workers.dev').replace(/\/$/, '');
const [cmd, ...keys] = args;
const KEY_RE = /^[a-z0-9]{1,40}$/;

async function get(p) {
  const r = await fetch(base + p, { cache: 'no-store' });
  if (!r.ok) throw new Error(`GET ${p}: HTTP ${r.status}`);
  return r;
}
// key -> version of every logo in D1, from the public state
async function remoteList() {
  const j = await (await get('/api/state')).json();
  return (j.state && j.state.logos) || {};
}
const remotePng = async (k, v) => Buffer.from(await (await get(`/logos/${k}.png?v=${v}`)).arrayBuffer());
const localKeys = () => fs.readdirSync(dir).filter((f) => f.endsWith('.png') && KEY_RE.test(f.slice(0, -4))).map((f) => f.slice(0, -4)).sort();
const localPng = (k) => fs.readFileSync(path.join(dir, `${k}.png`));
// width x height of a PNG, or null when it isn't one
function pngSize(b) {
  if (b.length < 24 || b.toString('latin1', 1, 4) !== 'PNG' || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

async function compare() {
  const list = await remoteList();
  const local = new Set(localKeys());
  const out = { same: [], differ: [], onlyRemote: [], onlyLocal: [...local].filter((k) => !(k in list)) };
  for (const [k, v] of Object.entries(list).sort()) {
    if (!local.has(k)) { out.onlyRemote.push(k); continue; }
    (Buffer.compare(await remotePng(k, v), localPng(k)) === 0 ? out.same : out.differ).push(k);
  }
  return { list, ...out };
}

async function exportAll() {
  fs.mkdirSync(dir, { recursive: true });
  const list = await remoteList();
  for (const [k, v] of Object.entries(list).sort()) {
    const png = await remotePng(k, v);
    const size = pngSize(png);
    fs.writeFileSync(path.join(dir, `${k}.png`), png);
    console.log(`  ${k}.png  ${size ? size.join('x') : 'not a PNG?'}  ${png.length} B`);
  }
  for (const k of localKeys().filter((x) => !(x in list))) {
    fs.unlinkSync(path.join(dir, `${k}.png`));
    console.log(`  removed ${k}.png (not in D1)`);
  }
  const other = fs.readdirSync(dir).filter((f) => !(f.endsWith('.png') && KEY_RE.test(f.slice(0, -4))));
  if (other.length) console.log(`  other files in team_logo/ (not logos of a team key): ${other.join(', ')}`);
  console.log(`${Object.keys(list).length} logos exported from ${base}`);
}

function adminPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  try {
    const line = fs.readFileSync(path.join(root, '.dev.vars'), 'utf8').split('\n').find((l) => l.startsWith('ADMIN_PASSWORD='));
    if (line) return line.slice(line.indexOf('=') + 1).trim().replace(/^"|"$/g, '');
  } catch { /* no .dev.vars */ }
  return null;
}

async function importSome() {
  const pw = adminPassword();
  if (!pw) throw new Error('ADMIN_PASSWORD not set (environment or .dev.vars)');
  for (const k of keys) if (!KEY_RE.test(k) || !fs.existsSync(path.join(dir, `${k}.png`))) throw new Error(`no team_logo/${k}.png`);
  const c = keys.length ? null : await compare();
  const todo = keys.length ? keys : [...c.differ, ...c.onlyLocal];
  if (!todo.length) { console.log('team_logo/ already matches D1, nothing to upload'); return; }
  for (const k of todo) { // same rules as the admin page: a 128x128 PNG under 300 KB
    const size = pngSize(localPng(k));
    if (!size || size[0] !== 128 || size[1] !== 128) throw new Error(`${k}.png must be a 128x128 PNG (the admin page converts any image)`);
    if (localPng(k).length > 290 * 1024) throw new Error(`${k}.png is over 300 KB`);
  }
  const headers = { 'content-type': 'application/json', origin: base, 'x-admin-password': pw };
  // check the password once first: every wrong one counts toward the admin lockout (src/guard.js)
  const chk = await fetch(`${base}/api/admin/check`, { headers });
  if (!chk.ok) throw new Error(`admin login failed: HTTP ${chk.status}`);
  for (const [i, k] of todo.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 3500)); // writes are limited to 20 a minute per IP
    const r = await fetch(`${base}/api/admin/logo`, { method: 'POST', headers, body: JSON.stringify({ key: k, png: localPng(k).toString('base64') }) });
    if (!r.ok) throw new Error(`upload ${k}: HTTP ${r.status} ${await r.text()}`);
    console.log(`  uploaded ${k}.png`);
  }
  console.log(`${todo.length} logos uploaded to ${base}`);
}

try {
  if (cmd === 'export') await exportAll();
  else if (cmd === 'import') await importSome();
  else if (cmd === 'check') {
    const c = await compare();
    console.log(`same ${c.same.length} · differ: ${c.differ.join(' ') || '-'} · only in D1: ${c.onlyRemote.join(' ') || '-'} · only in team_logo/: ${c.onlyLocal.join(' ') || '-'}`);
    if (c.differ.length || c.onlyRemote.length || c.onlyLocal.length) process.exitCode = 1;
  } else {
    console.error('usage: node scripts/logos.mjs export | check | import [key…] [--base <url>]  (see the top of this file)');
    process.exitCode = 2;
  }
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 1;
}
