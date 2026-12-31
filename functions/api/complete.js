import {
  addFlag,
  checkAndExpireAttempt,
  CLASSIC_ROOMS,
  dbMissingResponse,
  EXPIRY_GRACE_MS,
  getSession,
  HIGH_TAB_SWITCH_LIMIT,
  isConfigured,
  json,
  logEvent,
  MIN_TOTAL_MS,
  sanitizeAttemptPublic,
} from '../_lib/common.js';

export async function onRequestPost({ request, env }) {
  if (!isConfigured(env)) return dbMissingResponse(env);
  let session = await getSession(request, env);
  if (!session) return json({ ok: false, error: 'Not signed in.' }, 401);

  session = await checkAndExpireAttempt(env, session);

  if (session.status === 'completed') {
    return json({ ok: true, alreadyCompleted: true, serverNow: Date.now(), attempt: sanitizeAttemptPublic(session) });
  }

  const now = Date.now();
  // Ensure we always have a server-side start time
  if (!session.started_at) {
    return json({ ok: false, error: 'Attempt has not been started on the server.' }, 409);
  }

  // Strictly server-computed duration (never trust client duration!)
  const durationMs = Math.max(0, now - session.started_at);
  let flag = session.review_flag;

  if (session.status === 'expired' || (session.deadline_at && now > session.deadline_at + EXPIRY_GRACE_MS)) {
    flag = addFlag(flag, 'expired_submit');
    await env.DB.prepare(`UPDATE attempts SET status = 'expired', last_seen_at = ?, review_flag = ? WHERE id = ?`)
      .bind(now, flag, session.id)
      .run();
    await logEvent(env, session.id, 'flag', null, `expired_submit:duration_ms=${durationMs}`);
    return json({ ok: false, error: 'Time limit exceeded on server clock.', expired: true, serverNow: now }, 409);
  }

  // Anti-cheat validation on Classic rooms
  if (session.mode === 'classic') {
    const roomsRes = await env.DB.prepare(`SELECT room_id FROM room_progress WHERE attempt_id = ?`).bind(session.id).all();
    const solved = new Set((roomsRes.results || []).map((r) => r.room_id));
    for (const reqRoom of CLASSIC_ROOMS) {
      if (!solved.has(reqRoom)) {
        flag = addFlag(flag, `skipped_room:${reqRoom}`);
      }
    }
  }

  if (durationMs < MIN_TOTAL_MS) flag = addFlag(flag, 'too_fast_total');
  if ((session.tab_switches || 0) >= HIGH_TAB_SWITCH_LIMIT) flag = addFlag(flag, 'high_tab_switches');

  await env.DB.prepare(
    `UPDATE attempts
     SET status = 'completed',
         finished_at = ?,
         duration_ms = ?,
         last_seen_at = ?,
         review_flag = ?
     WHERE id = ? AND status = 'playing'`
  )
    .bind(now, durationMs, now, flag, session.id)
    .run();

  await logEvent(env, session.id, 'completed', 'vault', `duration_ms=${durationMs}`);

  const updated = await env.DB.prepare(
    `SELECT a.*, p.name AS player_name, p.email AS player_email, p.team_name, p.code AS invite_code
     FROM attempts a JOIN participants p ON p.id = a.participant_id
     WHERE a.id = ?`
  )
    .bind(session.id)
    .first();

  return json({ ok: true, alreadyCompleted: false, serverNow: now, attempt: sanitizeAttemptPublic(updated) });
}
