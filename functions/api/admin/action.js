import { cleanText, json, normalizeCode, normalizeEmail, readJson, requireAdmin } from '../../_lib/common.js';

export async function onRequestPost({ request, env }) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const body = await readJson(request);
  if (!body || !body.action) return json({ ok: false, error: 'Missing action.' }, 400);

  if (body.action === 'seed_participants') {
    const list = Array.isArray(body.participants) ? body.participants : [];
    if (!list.length || list.length > 500) {
      return json({ ok: false, error: 'Provide between 1 and 500 participants.' }, 400);
    }
    const now = Date.now();
    let inserted = 0;
    let skipped = 0;
    for (const item of list) {
      const code = normalizeCode(item.code);
      const name = cleanText(item.name || code || 'Competitor', 80);
      const email = normalizeEmail(item.email);
      const teamName = cleanText(item.teamName, 80);
      if (!code && !email) {
        skipped++;
        continue;
      }
      try {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO participants (id, code, name, email, team_name, created_at) VALUES (?, ?, ?, ?, ?, ?)`
        )
          .bind(crypto.randomUUID(), code || null, name, email || null, teamName || null, now)
          .run();
        inserted++;
      } catch {
        skipped++;
      }
    }
    return json({ ok: true, inserted, skipped });
  }

  if (body.action === 'clear_flags') {
    const attemptId = cleanText(body.attemptId, 80);
    if (!attemptId) return json({ ok: false, error: 'Missing attemptId.' }, 400);
    const note = cleanText(body.note, 200) || null;
    await env.DB.prepare(`UPDATE attempts SET review_flag = NULL, admin_note = COALESCE(?, admin_note) WHERE id = ?`)
      .bind(note, attemptId)
      .run();
    return json({ ok: true });
  }

  if (body.action === 'flag_attempt') {
    const attemptId = cleanText(body.attemptId, 80);
    const flag = cleanText(body.flag || 'manual_review', 120);
    const note = cleanText(body.note, 200) || null;
    if (!attemptId) return json({ ok: false, error: 'Missing attemptId.' }, 400);
    await env.DB.prepare(`UPDATE attempts SET review_flag = ?, admin_note = COALESCE(?, admin_note) WHERE id = ?`)
      .bind(flag, note, attemptId)
      .run();
    return json({ ok: true });
  }

  if (body.action === 'reset_attempt') {
    const attemptId = cleanText(body.attemptId, 80);
    if (!attemptId) return json({ ok: false, error: 'Missing attemptId.' }, 400);
    await env.DB.prepare(`DELETE FROM room_progress WHERE attempt_id = ?`).bind(attemptId).run();
    await env.DB.prepare(`DELETE FROM events WHERE attempt_id = ?`).bind(attemptId).run();
    await env.DB.prepare(`DELETE FROM attempts WHERE id = ?`).bind(attemptId).run();
    return json({ ok: true });
  }

  return json({ ok: false, error: `Unknown action: ${body.action}` }, 400);
}
