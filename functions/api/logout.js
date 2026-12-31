import { clearSessionCookie, json } from '../_lib/common.js';

export async function onRequestPost({ request }) {
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(request) });
}
