export const COOKIE_NAME = 'bw_session';
export const CLASSIC_ROOMS = ['foyer', 'library', 'cellar', 'gallery', 'study'];
export const ACTIVE_WINDOW_MS = 90 * 1000;
export const EXPIRY_GRACE_MS = 10 * 1000;
export const MIN_TOTAL_MS = 2 * 60 * 1000;     // < 2 min completion flagged
export const MIN_ROOM_SPLIT_MS = 15 * 1000;    // < 15 sec room solve flagged
export const MAX_CLOCK_DRIFT_MS = 5 * 60 * 1000;
export const HIGH_TAB_SWITCH_LIMIT = 15;

export function getDurationMs(env) {
  const mins = Number(env?.GAME_DURATION_MINUTES || 60);
  return Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60 * 1000) : 60 * 60 * 1000;
}

export function isConfigured(env) {
  return Boolean(env && env.DB && env.SESSION_SECRET && String(env.SESSION_SECRET).length >= 16);
}

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

export function dbMissingResponse(env) {
  return json(
    {
      ok: false,
      error: !env?.DB
        ? 'Backend database (D1 binding DB) is not configured yet.'
        : 'SESSION_SECRET env var must be set (min 16 characters).',
      configured: false,
    },
    503
  );
}

export async function readJson(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    if (text.length > 64 * 1024) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function getClientIp(request) {
  return request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || 'unknown';
}

export function getUserAgent(request) {
  return (request.headers.get('User-Agent') || 'unknown').slice(0, 300);
}

export async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input ?? ''));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function hmacSign(secret, payload) {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return toBase64Url(new Uint8Array(sig));
}

export async function hmacVerify(secret, payload, sigB64Url) {
  try {
    const key = await importHmacKey(secret);
    const sigBytes = fromBase64Url(sigB64Url);
    return await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(payload));
  } catch {
    return false;
  }
}

export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

export function parseCookies(request) {
  const header = request.headers.get('Cookie') || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

export async function makeSessionCookie(secret, attemptId, sessionToken, request) {
  const payload = `${attemptId}.${sessionToken}`;
  const sig = await hmacSign(secret, payload);
  const value = `${payload}.${sig}`;
  const isHttps = new URL(request.url).protocol === 'https:';
  const attrs = [
    `${COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=604800',
  ];
  if (isHttps) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearSessionCookie(request) {
  const isHttps = new URL(request.url).protocol === 'https:';
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`;
}

export async function getSession(request, env) {
  if (!isConfigured(env)) return null;
  const cookies = parseCookies(request);
  const raw = cookies[COOKIE_NAME];
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  const [attemptId, token, sig] = parts;
  if (!attemptId || !token || !sig) return null;
  const valid = await hmacVerify(env.SESSION_SECRET, `${attemptId}.${token}`, sig);
  if (!valid) return null;

  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT a.*, p.name AS player_name, p.email AS player_email, p.team_name, p.code AS invite_code
     FROM attempts a
     JOIN participants p ON p.id = a.participant_id
     WHERE a.id = ? AND a.session_token_hash = ?`
  )
    .bind(attemptId, tokenHash)
    .first();

  return row || null;
}

export function addFlag(existing, newFlag) {
  const set = new Set(
    String(existing || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (newFlag) set.add(newFlag);
  return set.size ? Array.from(set).join(',') : null;
}

export function sanitizeAttemptPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    playerName: row.player_name,
    teamName: row.team_name || null,
    mode: row.mode,
    status: row.status,
    entryAt: row.entry_at,
    startedAt: row.started_at,
    deadlineAt: row.deadline_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    wrongAnswers: row.wrong_answers,
    hintsUsed: row.hints_used,
    vaultAttempts: row.vault_attempts,
    roomsSolved: row.rooms_solved,
  };
}

export async function logEvent(env, attemptId, eventType, roomId = null, detail = null) {
  await env.DB.prepare(
    `INSERT INTO events (attempt_id, event_type, room_id, detail, created_at) VALUES (?, ?, ?, ?, ?)`
  )
    .bind(attemptId, eventType, roomId, detail ? String(detail).slice(0, 500) : null, Date.now())
    .run();
}

export async function checkAndExpireAttempt(env, row) {
  if (row && row.status === 'playing' && row.deadline_at && Date.now() > row.deadline_at + EXPIRY_GRACE_MS) {
    await env.DB.prepare(`UPDATE attempts SET status = 'expired', last_seen_at = ? WHERE id = ? AND status = 'playing'`)
      .bind(Date.now(), row.id)
      .run();
    await logEvent(env, row.id, 'expired', null, 'Server deadline reached');
    return { ...row, status: 'expired' };
  }
  return row;
}

export async function requireAdmin(request, env) {
  if (!env?.DB) return json({ ok: false, error: 'D1 binding DB is not configured.' }, 503);
  if (!env?.ADMIN_KEY || String(env.ADMIN_KEY).length < 8) {
    return json({ ok: false, error: 'ADMIN_KEY secret is not configured (min 8 chars).' }, 503);
  }
  const auth = request.headers.get('Authorization') || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const headerKey = request.headers.get('X-Admin-Key') || bearer;
  if (!headerKey) return json({ ok: false, error: 'Missing admin key.' }, 401);
  // Compare SHA-256 digests to avoid leaking length via timing
  const [a, b] = await Promise.all([sha256Hex(headerKey), sha256Hex(String(env.ADMIN_KEY))]);
  if (!timingSafeEqualStr(a, b)) return json({ ok: false, error: 'Invalid admin key.' }, 403);
  return null;
}

export async function verifyTurnstile(token, secret, ip) {
  if (!secret) return true;
  if (!token) return false;
  try {
    const form = new FormData();
    form.append('secret', secret);
    form.append('response', String(token));
    if (ip && ip !== 'unknown') form.append('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.success);
  } catch {
    return false;
  }
}

export function normalizeCode(code) {
  return String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase().slice(0, 160);
}

export function cleanText(val, maxLen = 80) {
  return String(val || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}
