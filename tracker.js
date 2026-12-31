(function () {
  'use strict';

  var SAVE_KEY = 'blackwood-job-save-v1';
  var mode = location.pathname.indexOf('/3d') === 0 ? '3d' : location.pathname.indexOf('/classic') === 0 ? 'classic' : null;
  if (!mode) return;

  var state = {
    configured: false,
    requireLogin: false,
    signedIn: false,
    attempt: null,
    serverOffsetMs: 0,
    heartbeatTimer: null,
    clockTimer: null,
    pendingTabSwitches: 0,
    prevSave: null,
    hudEl: null,
  };

  function serverNow() {
    return Date.now() + state.serverOffsetMs;
  }

  function postJson(url, body, keepalive) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      keepalive: Boolean(keepalive),
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false }; });
    }).catch(function () {
      return { ok: false };
    });
  }

  function fmtMs(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var m = Math.floor(total / 60);
    var s = total % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function ensureHud() {
    if (state.hudEl) return state.hudEl;
    var el = document.createElement('div');
    el.id = 'bw-competition-hud';
    el.style.cssText = [
      'position:fixed',
      'right:12px',
      'bottom:12px',
      'z-index:9999',
      'background:rgba(10,9,8,0.88)',
      'border:1px solid rgba(201,162,74,0.65)',
      'color:#ece3cf',
      'padding:6px 11px',
      'border-radius:6px',
      'font:600 12px/1.3 system-ui,-apple-system,Segoe UI,sans-serif',
      'letter-spacing:0.04em',
      'box-shadow:0 4px 16px rgba(0,0,0,0.45)',
      'pointer-events:auto',
      'display:none',
      'max-width:260px',
    ].join(';');
    (document.body || document.documentElement).appendChild(el);
    state.hudEl = el;
    return el;
  }

  function renderHud() {
    var a = state.attempt;
    if (!state.configured || !state.signedIn || !a) {
      if (state.hudEl) state.hudEl.style.display = 'none';
      return;
    }
    var el = ensureHud();
    el.style.display = 'block';
    el.textContent = '';

    var dot = document.createElement('span');
    dot.style.cssText = 'display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:7px;vertical-align:middle;';

    var text = document.createElement('span');
    if (a.status === 'completed') {
      dot.style.background = '#4ade80';
      text.textContent = 'OFFICIAL FINISH: ' + fmtMs(a.durationMs || 0);
    } else if (a.status === 'expired') {
      dot.style.background = '#f87171';
      text.textContent = 'TIME UP (SERVER)';
    } else if (a.status === 'playing' && a.deadlineAt) {
      var rem = a.deadlineAt - serverNow();
      dot.style.background = rem < 5 * 60 * 1000 ? '#fbbf24' : '#c9a24a';
      text.textContent = 'SERVER CLOCK: ' + fmtMs(rem);
    } else {
      dot.style.background = '#c9a24a';
      text.textContent = 'SIGNED IN · READY';
    }
    el.appendChild(dot);
    el.appendChild(text);
  }

  function showBannerNotice(title, msg) {
    if (document.getElementById('bw-lock-banner')) return;
    var wrap = document.createElement('div');
    wrap.id = 'bw-lock-banner';
    wrap.style.cssText = [
      'position:fixed',
      'left:50%',
      'top:14px',
      'transform:translateX(-50%)',
      'z-index:10000',
      'background:rgba(16,12,8,0.95)',
      'border:1px solid #c9a24a',
      'color:#f1e4c2',
      'padding:10px 16px',
      'border-radius:6px',
      'font:500 13px/1.4 system-ui,-apple-system,Segoe UI,sans-serif',
      'text-align:center',
      'box-shadow:0 8px 28px rgba(0,0,0,0.6)',
      'max-width:min(92vw,460px)',
    ].join(';');
    var strong = document.createElement('strong');
    strong.textContent = title;
    strong.style.color = '#e6c779';
    wrap.appendChild(strong);
    wrap.appendChild(document.createTextNode(' ' + msg + ' '));
    var link = document.createElement('a');
    link.href = '/';
    link.textContent = 'Home';
    link.style.cssText = 'color:#e6c779;text-decoration:underline;margin-left:4px;';
    wrap.appendChild(link);
    (document.body || document.documentElement).appendChild(wrap);
  }

  function syncAttempt(res) {
    if (res && typeof res.serverNow === 'number') {
      state.serverOffsetMs = res.serverNow - Date.now();
    }
    if (res && res.attempt) {
      state.attempt = res.attempt;
      state.signedIn = true;
      renderHud();
    }
  }

  function startTimers() {
    if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
    if (state.clockTimer) clearInterval(state.clockTimer);

    state.clockTimer = setInterval(renderHud, 1000);
    state.heartbeatTimer = setInterval(function () {
      if (!state.signedIn) return;
      var delta = state.pendingTabSwitches;
      state.pendingTabSwitches = 0;
      postJson('/api/heartbeat', { tabSwitchesDelta: delta, clientClockMs: Date.now() }).then(function (res) {
        if (res && res.ok) {
          if (typeof res.serverNow === 'number') state.serverOffsetMs = res.serverNow - Date.now();
          if (state.attempt) {
            if (res.status) state.attempt.status = res.status;
            if (res.deadlineAt) state.attempt.deadlineAt = res.deadlineAt;
            renderHud();
          }
        }
      });
    }, 30000);
  }

  function safeParse(str) {
    try {
      var obj = JSON.parse(str);
      // Zustand persist wraps as { state: {...}, version: 1 }
      return obj && typeof obj === 'object' ? (obj.state || obj) : null;
    } catch {
      return null;
    }
  }

  function sumHints(hintsUsed) {
    if (!hintsUsed || typeof hintsUsed !== 'object') return 0;
    var sum = 0;
    Object.keys(hintsUsed).forEach(function (k) {
      sum += Number(hintsUsed[k]) || 0;
    });
    return sum;
  }

  function handleClassicSave(next) {
    if (!next || !state.signedIn) return;
    var prev = state.prevSave;
    state.prevSave = JSON.parse(JSON.stringify(next));

    // Start clock on server when player transitions into playing (or already playing without server start)
    if (
      (next.status === 'playing' || next.status === 'vault' || next.status === 'reveal') &&
      state.attempt &&
      !state.attempt.startedAt
    ) {
      tracker.start();
    }

    if (!prev) {
      // Initial load: if already playing locally, record already-completed rooms gracefully
      if (next.status === 'playing' && Array.isArray(next.completed)) {
        next.completed.forEach(function (r) { tracker.roomSolved(r); });
      }
      if (next.status === 'reveal' || (next.vaultOpened && next.finishedAt)) {
        tracker.complete();
      }
      return;
    }

    // Detect local reset/restart attempt while server run is active
    if (
      (prev.status === 'playing' || prev.status === 'vault') &&
      next.status === 'title' &&
      state.attempt &&
      state.attempt.status === 'playing'
    ) {
      postJson('/api/event', { type: 'restart_attempt', detail: 'Classic localStorage reset to title' });
    }

    // Newly solved rooms
    var prevRooms = new Set(Array.isArray(prev.completed) ? prev.completed : []);
    var nextRooms = Array.isArray(next.completed) ? next.completed : [];
    nextRooms.forEach(function (r) {
      if (!prevRooms.has(r)) {
        var wrongForRoom = (next.wrongByRoom && next.wrongByRoom[r]) || 0;
        var hintForRoom = (next.hintsUsed && next.hintsUsed[r]) || 0;
        postJson('/api/event', { type: 'room_solved', roomId: r, wrongCount: wrongForRoom, hintCount: hintForRoom });
      }
    });

    // Wrong answers delta
    var wrongDiff = (Number(next.wrongAnswers) || 0) - (Number(prev.wrongAnswers) || 0);
    if (wrongDiff > 0) {
      var roomCtx = next.status === 'vault' ? 'vault' : (nextRooms[nextRooms.length - 1] || null);
      postJson('/api/event', { type: 'wrong_answer', roomId: roomCtx, delta: wrongDiff });
    }

    // Hints delta
    var hintDiff = sumHints(next.hintsUsed) - sumHints(prev.hintsUsed);
    if (hintDiff > 0) {
      postJson('/api/event', { type: 'hint_used', delta: hintDiff });
    }

    // Vault opened -> official completion
    if ((next.vaultOpened && !prev.vaultOpened) || (next.status === 'reveal' && prev.status !== 'reveal')) {
      postJson('/api/event', { type: 'vault_opened', roomId: 'vault' }).then(function () {
        tracker.complete();
      });
    }

    // Expired
    if (next.status === 'expired' && prev.status !== 'expired') {
      tracker.expire();
    }
  }

  // Install localStorage observer before the Classic Vite bundle executes
  if (mode === 'classic' && window.Storage && Storage.prototype && Storage.prototype.setItem) {
    var origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      origSetItem.apply(this, arguments);
      if (key === SAVE_KEY && typeof value === 'string') {
        var parsed = safeParse(value);
        if (parsed) handleClassicSave(parsed);
      }
    };
  }

  var tracker = {
    getState: function () { return state; },
    gameLoaded: function () {
      if (!state.signedIn) return;
      postJson('/api/event', { type: 'game_loaded', detail: 'mode=' + mode });
    },
    start: function () {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/start', {}).then(function (res) {
        syncAttempt(res);
        return res;
      });
    },
    roomSolved: function (roomId, wrongCount, hintCount) {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/event', {
        type: 'room_solved',
        roomId: roomId,
        wrongCount: wrongCount || 0,
        hintCount: hintCount || 0,
      });
    },
    wrongAnswer: function (roomId, delta) {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/event', { type: 'wrong_answer', roomId: roomId || null, delta: delta || 1 });
    },
    hintUsed: function (roomId, delta) {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/event', { type: 'hint_used', roomId: roomId || null, delta: delta || 1 });
    },
    vaultOpened: function () {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/event', { type: 'vault_opened', roomId: 'vault' });
    },
    complete: function () {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/complete', {}, true).then(function (res) {
        syncAttempt(res);
        if (res && res.ok && res.attempt && !res.alreadyCompleted) {
          showBannerNotice('Official Finish Recorded:', fmtMs(res.attempt.durationMs || 0));
        }
        return res;
      });
    },
    expire: function () {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/event', { type: 'expired' }, true).then(function (res) {
        if (state.attempt) state.attempt.status = 'expired';
        renderHud();
        return res;
      });
    },
    heartbeat: function () {
      if (!state.signedIn) return Promise.resolve({ ok: false });
      return postJson('/api/heartbeat', { clientClockMs: Date.now() });
    },
  };

  window.BlackwoodTracker = tracker;

  document.addEventListener('visibilitychange', function () {
    if (!state.signedIn) return;
    if (document.hidden) {
      state.pendingTabSwitches++;
      postJson('/api/event', { type: 'tab_hidden' }, true);
    } else {
      postJson('/api/event', { type: 'tab_visible' }, true);
    }
  });

  // Boot: check backend config & existing session
  fetch('/api/config', { credentials: 'same-origin', cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (cfg) {
      if (!cfg || !cfg.ok) return;
      state.configured = Boolean(cfg.configured);
      state.requireLogin = Boolean(cfg.requireLogin);
      if (typeof cfg.serverNow === 'number') state.serverOffsetMs = cfg.serverNow - Date.now();
      if (cfg.attempt) {
        state.attempt = cfg.attempt;
        state.signedIn = true;
        renderHud();
        startTimers();

        if (cfg.attempt.status === 'completed') {
          showBannerNotice('Official Run Completed:', 'Recorded time ' + fmtMs(cfg.attempt.durationMs || 0) + '.');
        } else if (cfg.attempt.status === 'expired') {
          showBannerNotice('Time Expired:', 'Your official server clock has ended.');
        }

        if (mode === 'classic') {
          try {
            var existing = safeParse(localStorage.getItem(SAVE_KEY) || '');
            if (existing) handleClassicSave(existing);
          } catch {}
        }
      }
    })
    .catch(function () {});
})();
