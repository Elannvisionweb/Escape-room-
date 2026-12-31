import {
  addFlag,
  checkAndExpireAttempt,
  CLASSIC_ROOMS,
  dbMissingResponse,
  getSession,
  isConfigured,
  json,
  logEvent,
  MIN_ROOM_SPLIT_MS,
  readJson,
} from '../_lib/common.js';

const ALLOWED_EVENTS = new Set([
  'game_loaded',
  'room_solved',
  'wrong_answer',
  'hint_used',
  'vault_opened',
  'tab_hidden',
  'tab_visible',
  'expired',
  'restart_attempt',
]);

export async function onRequestPost({ request, env }) {
  if (!isConfigured(env)) return dbMissingResponse(env);
  let session = await getSession(request, env);
  if (!session) return json({ ok: false, error: 'Not signed in.' }, 401);

  session = await checkAndExpireAttempt(env, session);
  const body = await readJson(request);
  if (!body || !ALLOWED_EVENTS.has(body.type)) {
    return json({ ok: false, error: 'Invalid event type.' }, 400);
  }

  const now = Date.now();
  const roomId = typeof body.roomId === 'string' ? body.roomId.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 32) : null;
  const detail = body.detail ? String(body.detail).slice(0, 200) : null;

  let flag = session.review_flag;
  let wrongDelta = 0;
  let hintDelta = 0;
  let vaultDelta = 0;
  let tabDelta = 0;

  if (body.type === 'room_solved' && roomId && session.status === 'playing') {
    const existing = await env.DB.prepare(`SELECT room_id FROM room_progress WHERE attempt_id = ? AND room_id = ?`)
      .bind(session.id, roomId)
      .first();

    if (!existing) {
      const prevRows = await env.DB.prepare(
        `SELECT room_id, solved_at FROM room_progress WHERE attempt_id = ? ORDER BY solved_at DESC`
      )
        .bind(session.id)
        .all();
      const prevList = prevRows.results || [];
      const refTime = prevList.length ? prevList[0].solved_at : session.started_at || session.entry_at;
      const splitMs = Math.max(0, now - refTime);

      // Anti-cheat: room order check for Classic
      if (session.mode === 'classic') {
        const expectedIdx = CLASSIC_ROOMS.indexOf(roomId);
        if (expectedIdx > 0) {
          const solvedIds = new Set(prevList.map((r) => r.room_id));
          const missingPrev = CLASSIC_ROOMS.slice(0, expectedIdx).some((r) => !solvedIds.has(r));
          if (missingPrev) {
            flag = addFlag(flag, `out_of_order:${roomId}`);
            await logEvent(env, session.id, 'flag', roomId, `out_of_order:${roomId}`);
          }
        }
      }

      if (splitMs < MIN_ROOM_SPLIT_MS) {
        flag = addFlag(flag, `too_fast_room:${roomId}`);
        await logEvent(env, session.id, 'flag', roomId, `too_fast_room:${splitMs}ms`);
      }

      await env.DB.prepare(
        `INSERT INTO room_progress (attempt_id, room_id, solved_at, split_ms, wrong_count, hints_used) VALUES (?, ?, ?, ?, ?, ?)`
      )
        .bind(session.id, roomId, now, splitMs, Math.max(0, Number(body.wrongCount || 0) | 0), Math.max(0, Number(body.hintCount || 0) | 0))
        .run();

      await env.DB.prepare(`UPDATE attempts SET rooms_solved = rooms_solved + 1, last_seen_at = ?, review_flag = ? WHERE id = ?`)
        .bind(now, flag, session.id)
        .run();
      await logEvent(env, session.id, 'room_solved', roomId, `split_ms=${splitMs}`);
      return json({ ok: true, recorded: true, splitMs, serverNow: now });
    }
    return json({ ok: true, recorded: false, serverNow: now });
  }

  if (body.type === 'wrong_answer' && session.status === 'playing') {
    wrongDelta = Math.max(1, Math.min(20, Number(body.delta || 1) | 0));
    if (roomId === 'vault') vaultDelta = wrongDelta;
  } else if (body.type === 'hint_used' && session.status === 'playing') {
    hintDelta = Math.max(1, Math.min(10, Number(body.delta || 1) | 0));
  } else if (body.type === 'tab_hidden' && session.status === 'playing') {
    tabDelta = 1;
  } else if (body.type === 'restart_attempt' && session.status === 'playing') {
    flag = addFlag(flag, 'restarted_local_save');
  } else if (body.type === 'expired' && session.status === 'playing') {
    await env.DB.prepare(`UPDATE attempts SET status = 'expired', last_seen_at = ? WHERE id = ? AND status = 'playing'`)
      .bind(now, session.id)
      .run();
    await logEvent(env, session.id, 'expired', roomId, detail || 'Client reported expiry');
    return json({ ok: true, status: 'expired', serverNow: now });
  }

  await env.DB.prepare(
    `UPDATE attempts
     SET last_seen_at = ?,
         wrong_answers = wrong_answers + ?,
         hints_used = hints_used + ?,
         vault_attempts = vault_attempts + ?,
         tab_switches = tab_switches + ?,
         review_flag = ?
     WHERE id = ?`
  )
    .bind(now, wrongDelta, hintDelta, vaultDelta, tabDelta, flag, session.id)
    .run();

  await logEvent(env, session.id, body.type, roomId, detail);
  return json({ ok: true, serverNow: now });
}
