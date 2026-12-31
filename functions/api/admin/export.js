import { requireAdmin } from '../../_lib/common.js';

function csvCell(val) {
  let s = val == null ? '' : String(val);
  // Prevent CSV formula injection when opened in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function fmtIso(ms) {
  return ms ? new Date(ms).toISOString() : '';
}

function fmtDur(ms) {
  if (typeof ms !== 'number') return '';
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export async function onRequestGet({ request, env }) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const res = await env.DB.prepare(
    `SELECT p.code, p.name, p.email, p.team_name, a.mode, a.status,
            a.entry_at, a.started_at, a.finished_at, a.duration_ms,
            a.rooms_solved, a.wrong_answers, a.hints_used, a.vault_attempts,
            a.tab_switches, a.review_flag, a.admin_note, a.ip_hash
     FROM attempts a
     JOIN participants p ON p.id = a.participant_id
     ORDER BY
       CASE a.status WHEN 'completed' THEN 0 WHEN 'playing' THEN 1 ELSE 2 END,
       COALESCE(a.duration_ms, 999999999) ASC,
       a.hints_used ASC,
       a.wrong_answers ASC`
  ).all();

  const header = [
    'Rank',
    'Code',
    'Name',
    'Email',
    'Team',
    'Mode',
    'Status',
    'Entry Time (UTC)',
    'Start Time (UTC)',
    'Finish Time (UTC)',
    'Duration',
    'Duration (ms)',
    'Rooms Solved',
    'Wrong Answers',
    'Hints Used',
    'Vault Attempts',
    'Tab Switches',
    'Flags',
    'Admin Note',
    'IP Hash (short)',
  ];

  const lines = [header.join(',')];
  let rank = 1;
  for (const r of res.results || []) {
    const rowRank = r.status === 'completed' ? rank++ : '';
    lines.push(
      [
        rowRank,
        r.code,
        r.name,
        r.email,
        r.team_name,
        r.mode,
        r.status,
        fmtIso(r.entry_at),
        fmtIso(r.started_at),
        fmtIso(r.finished_at),
        fmtDur(r.duration_ms),
        r.duration_ms ?? '',
        r.rooms_solved,
        r.wrong_answers,
        r.hints_used,
        r.vault_attempts,
        r.tab_switches,
        r.review_flag || '',
        r.admin_note || '',
        r.ip_hash ? r.ip_hash.slice(0, 10) : '',
      ]
        .map(csvCell)
        .join(',')
    );
  }

  return new Response(lines.join('\r\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="blackwood-leaderboard.csv"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
