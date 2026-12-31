import { getSession, isConfigured } from './_lib/common.js';

const BLOCKED_PREFIXES = ['/db/', '/functions/', '/wrangler.toml', '/backend_setup.md'];
const PROTECTED_HTML_PATHS = new Set(['/3d', '/3d/', '/3d/index.html', '/classic', '/classic/', '/classic/index.html']);

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const pathLower = url.pathname.toLowerCase();

  // Never expose schema, config templates, backend docs, or function source
  if (BLOCKED_PREFIXES.some((p) => pathLower === p || pathLower.startsWith(p))) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
    });
  }

  // Optional hard gate: require check-in before loading /3d/ or /classic/ HTML
  if (
    request.method === 'GET' &&
    PROTECTED_HTML_PATHS.has(pathLower) &&
    String(env?.REQUIRE_LOGIN || '').toLowerCase() === 'true' &&
    isConfigured(env)
  ) {
    const session = await getSession(request, env);
    if (!session) {
      const target = pathLower.startsWith('/3d') ? '/3d/' : '/classic/';
      return Response.redirect(`${url.origin}/?next=${encodeURIComponent(target)}&gate=1`, 302);
    }
    const desiredMode = pathLower.startsWith('/3d') ? '3d' : 'classic';
    if (session.mode && session.mode !== desiredMode && session.status !== 'completed') {
      return Response.redirect(`${url.origin}/${session.mode}/`, 302);
    }
  }

  const res = await next();
  const headers = new Headers(res.headers);
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!headers.has('X-Frame-Options') && !pathLower.startsWith('/api/')) headers.set('X-Frame-Options', 'SAMEORIGIN');

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}
