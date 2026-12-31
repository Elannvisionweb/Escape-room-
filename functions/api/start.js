import {
  checkAndExpireAttempt,
  dbMissingResponse,
  getDurationMs,
  getSession,
  isConfigured,
  json,
  logEvent,
  sanitizeAttemptPublic,
} from '../_lib/common.js';

export async function onRequestPost({ request, env }) {
  if (!isConfigured(env)) return dbMissingResponse(env);
  let session = await getSession(request, env);
  if (!session) return json({ ok: false, error: 'Not signed in.' }, 401);

  session = await checkAndExpireAttempt(env, session);
  const now = Date.now();

  if (session.started_at) {
    // Idempotent: never allow resetting the server clock!
    await env.DB.prepare(`UPDATE attempts SET last_seen_at = ? WHERE id = ?`).bind(now, session.id).run();
    return json({ ok: true, alreadyStarted: true, serverNow: now, attempt: sanitizeAttemptPublic(session) });
  }

  const deadlineAt = now + getDurationMs(env);
  await env.DB.prepare(
    `UPDATE attempts SET status = 'playing', started_at = ?, deadline_at = ?, last_seen_at = ? WHERE id = ? AND started_at IS NULL`
  )
    .bind(now, deadlineAt, now, session.id)
    .run();

  await logEvent(env, session.id, 'start', null, `mode=${session.mode},deadline=${deadlineAt}`);

  const updated = await env.DB.prepare(
    `SELECT a.*, p.name AS player_name, p.email AS player_email, p.team_name, p.code AS invite_code
     FROM attempts a JOIN participants p ON p.id = a.participant_id
     WHERE a.id = ?`
  )
    .bind(session.id)
    .first();

  return json({ ok: true, alreadyStarted: false, serverNow: now, attempt: sanitizeAttemptPublic(updated) });
}
