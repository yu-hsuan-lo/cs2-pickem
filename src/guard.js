// Abuse protection for the public API: short per-IP bursts (Workers rate-limit bindings, per data centre), longer
// lockouts kept in D1 (table guard: failed PINs, failed admin passwords, new entries per IP), Turnstile for new
// entries, cross-site request checks and a constant-time secret comparison.

export const clientIp = (req) => req.headers.get('cf-connecting-ip') || 'unknown';

// true while the key is under its limit; a missing binding (local tests) never blocks
export async function burstOk(limiter, key) {
  if (!limiter) return true;
  try { return (await limiter.limit({ key })).success; } catch { return true; }
}

// Fixed-window counters. `lockedUntil` is checked before trying a secret (or creating an entry), `bump` counts a
// failure (or a creation), `clear` forgets the key after a correct secret.
export async function lockedUntil(env, k, max) {
  const r = await env.DB.prepare('SELECT n, until FROM guard WHERE k = ?').bind(k).first();
  return r && r.until > Date.now() && r.n >= max ? r.until : 0;
}
export function bumpStmt(env, k, windowMs) {
  const now = Date.now();
  return env.DB.prepare(`INSERT INTO guard (k, n, until) VALUES (?, 1, ?)
    ON CONFLICT(k) DO UPDATE SET n = CASE WHEN until > ? THEN n + 1 ELSE 1 END,
      until = CASE WHEN until > ? THEN until ELSE ? END`)
    .bind(k, now + windowMs, now, now, now + windowMs);
}
export const bump = (env, k, windowMs) => bumpStmt(env, k, windowMs).run();
export const clear = (env, k) => env.DB.prepare('DELETE FROM guard WHERE k = ?').bind(k).run();
export const sweep = (env) => env.DB.prepare('DELETE FROM guard WHERE until < ?').bind(Date.now()).run();

// Compares two strings in constant time (hashing first gives both sides the same length).
export async function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

// Writes must be same-origin JSON: a JSON content type forces a CORS preflight, which another site's page cannot
// pass (no CORS headers here), and a foreign Origin / Sec-Fetch-Site is refused outright.
export function crossSite(req, url) {
  const origin = req.headers.get('origin');
  if (origin && origin !== url.origin) return true;
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  return !/^application\/json\b/i.test(req.headers.get('content-type') || '');
}

// Parses a JSON body of at most `max` bytes; null when it is larger or not JSON.
export async function readJson(req, max = 16 * 1024) {
  if (Number(req.headers.get('content-length') || 0) > max) return null;
  const text = await req.text().catch(() => '');
  if (!text || text.length > max) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// Cloudflare Turnstile. Without TURNSTILE_SECRET (not set up yet, or local tests) every token passes.
export async function turnstileOk(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return true;
  if (typeof token !== 'string' || !token || token.length > 4096) return false;
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET);
  body.append('response', token);
  if (ip !== 'unknown') body.append('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    return !!(await r.json()).success;
  } catch {
    return false;
  }
}

// Headers for every response the Worker itself makes (static files get theirs from public/_headers).
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
};
