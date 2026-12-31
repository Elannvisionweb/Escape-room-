import { ACTIVE_WINDOW_MS, json, requireAdmin } from '../../_lib/common.js';

export async function onRequestGet({ request, env }) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const now = Date.now();
  const activeCutoff = now - ACTIVE_WINDOW_MS;

  const [attemptsRes, roomsRes, participantCountRow] = await Promise.all([
    env.DB.prepare(
      `SELECT a.id, a.mode, a.status, a.entry_at, a.started_at, a.deadline_at, a.last_seen_at,
              a.finished_at, a.duration_ms, a.wrong_answers, a.hints_used, a.vault_attempts,
              a.tab_switches, a.rooms_solved, a.review_flag, a.admin_note, a.ip_hash,
              p.id AS participant_id, p.code AS invite_code, p.name, p.email, p.team_name
       FROM attempts a
       JOIN participants p ON p.id = a.participant_id
       ORDER BY
         CASE a.status WHEN 'completed' THEN 0 WHEN 'playing' THEN 1 WHEN 'registered' THEN 2 ELSE 3 END,
         COALESCE(a.duration_ms, 999999999) ASC,
         a.hints_used ASC,
         a.wrong_answers ASC,
         a.entry_at DESC`
    ).all(),
    env.DB.prepare(
      `SELECT attempt_id, room_id, solved_at, split_ms, wrong_count, hints_used FROM room_progress ORDER BY solved_at ASC`
    ).all(),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM participants`).first(),
  ]);

  const attempts = attemptsRes.results || [];
  const splitsByAttempt = {};
  for (const r of roomsRes.results || []) {
    if (!splitsByAttempt[r.attempt_id]) splitsByAttempt[r.attempt_id] = [];
    splitsByAttempt[r.attempt_id].push(r);
  }

  let currentlyPlaying = 0;
  let totalStarted = 0;
  let totalCompleted = 0;
  let totalExpired = 0;
  let flaggedCount = 0;
  const completedDurations = [];

  const enriched = attempts.map((a) => {
    const isActive = a.status === 'playing' && a.last_seen_at >= activeCutoff;
    if (isActive) currentlyPlaying++;
    if (a.started_at) totalStarted++;
    if (a.status === 'completed') {
      totalCompleted++;
      if (typeof a.duration_ms === 'number') completedDurations.push(a.duration_ms);
    }
    if (a.status === 'expired') totalExpired++;
    if (a.review_flag) flaggedCount++;
    return {
      ...a,
      ip_hash: a.ip_hash ? a.ip_hash.slice(0, 10) : null,
      is_active_now: isActive,
      splits: splitsByAttempt[a.id] || [],
    };
  });

  const avgDurationMs = completedDurations.length
    ? Math.round(completedDurations.reduce((s, v) => s + v, 0) / completedDurations.length)
    : null;
  const fastestDurationMs = completedDurations.length ? Math.min(...completedDurations) : null;

  return json({
    ok: true,
    serverNow: now,
    summary: {
      totalParticipants: participantCountRow?.cnt || 0,
      totalAttempts: attempts.length,
      currentlyPlaying,
      totalStarted,
      totalCompleted,
      totalExpired,
      flaggedCount,
      avgDurationMs,
      fastestDurationMs,
    },
    attempts: enriched,
  });
}
