import {
  addFlag,
  checkAndExpireAttempt,
  dbMissingResponse,
  getClientIp,
  getSession,
  getUserAgent,
  HIGH_TAB_SWITCH_LIMIT,
  isConfigured,
  json,
  logEvent,
  MAX_CLOCK_DRIFT_MS,
  readJson,
  sha256Hex,
} from '../_lib/common.js';

export async function onRequestPost({ request, env }) {
  if (!isConfigured(env)) return dbMissingResponse(env);
  let session = await getSession(request, env);
  if (!session) return json({ ok: false, error: 'Not signed in.' }, 401);

  session = await checkAndExpireAttempt(env, session);
  const body = (await readJson(request)) || {};
  const now = Date.now();
  const [ipHash, uaHash] = await Promise.all([sha256Hex(getClientIp(request)), sha256Hex(getUserAgent(request))]);

  let flag = session.review_flag;
  const newFlags = [];

  if (session.status === 'playing') {
    if (session.ip_hash && session.ip_hash !== ipHash) newFlags.push('ip_changed');
    if (session.ua_hash && session.ua_hash !== uaHash) newFlags.push('multi_device');
    if (typeof body.clientClockMs === 'number' && Number.isFinite(body.clientClockMs)) {
      if (Math.abs(body.clientClockMs - now) > MAX_CLOCK_DRIFT_MS) {
        newFlags.push('client_tamper_clock');
      }
    }
  }

  const tabDelta = Math.max(0, Math.min(20, Number(body.tabSwitchesDelta || 0) | 0));
  const nextTabs = (session.tab_switches || 0) + tabDelta;
  if (nextTabs >= HIGH_TAB_SWITCH_LIMIT) newFlags.push('high_tab_switches');

  for (const nf of newFlags) {
    if (!String(flag || '').includes(nf)) {
      flag = addFlag(flag, nf);
      await logEvent(env, session.id, 'flag', null, nf);
    }
  }

  await env.DB.prepare(`UPDATE attempts SET last_seen_at = ?, tab_switches = ?, review_flag = ? WHERE id = ?`)
    .bind(now, nextTabs, flag, session.id)
    .run();

  return json({
    ok: true,
    serverNow: now,
    status: session.status,
    deadlineAt: session.deadline_at,
  });
}
