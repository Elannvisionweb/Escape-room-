import {
  checkAndExpireAttempt,
  dbMissingResponse,
  getSession,
  isConfigured,
  json,
  sanitizeAttemptPublic,
} from '../_lib/common.js';

export async function onRequestGet({ request, env }) {
  if (!isConfigured(env)) return dbMissingResponse(env);
  let session = await getSession(request, env);
  if (!session) return json({ ok: false, error: 'Not signed in.' }, 401);

  session = await checkAndExpireAttempt(env, session);
  const rooms = await env.DB.prepare(
    `SELECT room_id, solved_at, split_ms, wrong_count, hints_used FROM room_progress WHERE attempt_id = ? ORDER BY solved_at ASC`
  )
    .bind(session.id)
    .all();

  return json({
    ok: true,
    serverNow: Date.now(),
    attempt: sanitizeAttemptPublic(session),
    roomProgress: rooms.results || [],
  });
}
