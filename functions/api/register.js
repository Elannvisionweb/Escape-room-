import {
  checkAndExpireAttempt,
  cleanText,
  dbMissingResponse,
  getClientIp,
  getUserAgent,
  isConfigured,
  json,
  logEvent,
  makeSessionCookie,
  normalizeCode,
  normalizeEmail,
  readJson,
  sanitizeAttemptPublic,
  sha256Hex,
  verifyTurnstile,
} from '../_lib/common.js';

export async function onRequestPost({ request, env }) {
  if (!isConfigured(env)) return dbMissingResponse(env);

  const body = await readJson(request);
  if (!body) return json({ ok: false, error: 'Invalid JSON request body.' }, 400);

  const ip = getClientIp(request);
  const ua = getUserAgent(request);

  if (env.TURNSTILE_SECRET_KEY) {
    const okHuman = await verifyTurnstile(body.turnstileToken, env.TURNSTILE_SECRET_KEY, ip);
    if (!okHuman) return json({ ok: false, error: 'Human verification failed. Please retry.' }, 403);
  }

  const name = cleanText(body.name, 80);
  const email = normalizeEmail(body.email);
  const teamName = cleanText(body.teamName, 80);
  const inviteCode = normalizeCode(body.inviteCode);
  const mode = body.mode === '3d' ? '3d' : body.mode === 'classic' ? 'classic' : null;
  const requireInvite = String(env.REQUIRE_INVITE_CODE || '').toLowerCase() === 'true';

  if (!mode) return json({ ok: false, error: 'Please select a valid game mode (3d or classic).' }, 400);
  if (requireInvite && !inviteCode) {
    return json({ ok: false, error: 'An invite / team code is required to enter this competition.' }, 400);
  }
  if (!requireInvite) {
    if (name.length < 2) return json({ ok: false, error: 'Please enter your name (at least 2 characters).' }, 400);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ ok: false, error: 'Please enter a valid email address.' }, 400);
    }
  }

  const [ipHash, uaHash] = await Promise.all([sha256Hex(ip), sha256Hex(ua)]);
  const now = Date.now();
  let participant = null;

  if (inviteCode) {
    participant = await env.DB.prepare(`SELECT * FROM participants WHERE code = ?`).bind(inviteCode).first();
    if (!participant && requireInvite) {
      return json({ ok: false, error: 'Invalid invite / team code.' }, 403);
    }
    if (participant && (name.length >= 2 || email || teamName)) {
      await env.DB.prepare(
        `UPDATE participants SET name = COALESCE(NULLIF(?, ''), name), email = COALESCE(NULLIF(?, ''), email), team_name = COALESCE(NULLIF(?, ''), team_name) WHERE id = ?`
      )
        .bind(name, email, teamName, participant.id)
        .run();
      participant = await env.DB.prepare(`SELECT * FROM participants WHERE id = ?`).bind(participant.id).first();
    }
  }

  if (!participant && email) {
    participant = await env.DB.prepare(`SELECT * FROM participants WHERE email = ?`).bind(email).first();
  }

  if (!participant) {
    const pid = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO participants (id, code, name, email, team_name, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(pid, inviteCode || null, name || 'Competitor', email || null, teamName || null, now)
      .run();
    participant = await env.DB.prepare(`SELECT * FROM participants WHERE id = ?`).bind(pid).first();
  }

  // One official attempt per participant: resume existing if present
  let attempt = await env.DB.prepare(
    `SELECT a.*, p.name AS player_name, p.email AS player_email, p.team_name, p.code AS invite_code
     FROM attempts a JOIN participants p ON p.id = a.participant_id
     WHERE a.participant_id = ?`
  )
    .bind(participant.id)
    .first();

  const sessionToken = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  const sessionTokenHash = await sha256Hex(sessionToken);

  if (attempt) {
    attempt = await checkAndExpireAttempt(env, attempt);
    // Do not allow switching mode mid-run after playing started
    const lockedMode = attempt.started_at ? attempt.mode : mode;
    let flag = attempt.review_flag;
    if (attempt.ip_hash && attempt.ip_hash !== ipHash && attempt.status === 'playing') {
      flag = flag ? (flag.includes('ip_changed') ? flag : `${flag},ip_changed`) : 'ip_changed';
    }
    if (attempt.ua_hash && attempt.ua_hash !== uaHash && attempt.status === 'playing') {
      flag = flag ? (flag.includes('multi_device') ? flag : `${flag},multi_device`) : 'multi_device';
    }
    await env.DB.prepare(
      `UPDATE attempts SET mode = ?, session_token_hash = ?, last_seen_at = ?, review_flag = ? WHERE id = ?`
    )
      .bind(lockedMode, sessionTokenHash, now, flag, attempt.id)
      .run();
    await logEvent(env, attempt.id, 'resume_login', null, `mode=${lockedMode}`);
    attempt = { ...attempt, mode: lockedMode, review_flag: flag };
  } else {
    // Check if another participant already used this IP (flag for review, don't block campus Wi-Fi)
    const dupIp = await env.DB.prepare(`SELECT id FROM attempts WHERE ip_hash = ? LIMIT 1`).bind(ipHash).first();
    const initialFlag = dupIp ? 'duplicate_ip' : null;
    const aid = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO attempts (
        id, participant_id, mode, status, entry_at, last_seen_at,
        ip_hash, ua_hash, session_token_hash, review_flag, created_at
      ) VALUES (?, ?, ?, 'registered', ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(aid, participant.id, mode, now, now, ipHash, uaHash, sessionTokenHash, initialFlag, now)
      .run();
    await logEvent(env, aid, 'entry', null, `mode=${mode}`);
    attempt = await env.DB.prepare(
      `SELECT a.*, p.name AS player_name, p.email AS player_email, p.team_name, p.code AS invite_code
       FROM attempts a JOIN participants p ON p.id = a.participant_id
       WHERE a.id = ?`
    )
      .bind(aid)
      .first();
  }

  const cookie = await makeSessionCookie(env.SESSION_SECRET, attempt.id, sessionToken, request);
  return json(
    {
      ok: true,
      serverNow: now,
      attempt: sanitizeAttemptPublic(attempt),
    },
    200,
    { 'Set-Cookie': cookie }
  );
}
