import {
  checkAndExpireAttempt,
  getDurationMs,
  getSession,
  isConfigured,
  json,
  sanitizeAttemptPublic,
} from '../_lib/common.js';

export async function onRequestGet({ request, env }) {
  const configured = isConfigured(env);
  let session = null;
  if (configured) {
    session = await getSession(request, env);
    if (session) session = await checkAndExpireAttempt(env, session);
  }
  return json({
    ok: true,
    configured,
    requireLogin: configured && String(env?.REQUIRE_LOGIN || '').toLowerCase() === 'true',
    requireInviteCode: configured && String(env?.REQUIRE_INVITE_CODE || '').toLowerCase() === 'true',
    turnstileSiteKey: env?.TURNSTILE_SITE_KEY || null,
    durationMinutes: Math.round(getDurationMs(env) / 60000),
    serverNow: Date.now(),
    attempt: sanitizeAttemptPublic(session),
  });
}
