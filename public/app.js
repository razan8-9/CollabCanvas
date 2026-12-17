'use strict';
/**
 * CollabCanvas browser client (no build step, no dependencies).
 *
 * Modes:
 *  - Live:  WebSocket to the Node server. The server is authoritative; this
 *           client renders the stroke log from the `welcome` snapshot, then
 *           applies broadcast events. On disconnect it reconnects with
 *           backoff and resyncs from a fresh snapshot.
 *  - Demo:  no server reachable (index.html opened from disk, ?demo=1, a
 *           static host such as GitHub Pages, or a WebSocket that fails /
 *           times out). Fully usable single-user board plus two clearly
 *           labeled simulated collaborators, so the UI demos instantly.
 *           Static hosts are detected up front so the page never sits in a
 *           broken "Connecting…" state waiting on a socket that cannot exist.
 *
 * All coordinates are normalized to [0, 1] (see shared/protocol.js), so the
 * board renders identically at any canvas size.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const canvas = $('board');
  const ctx = canvas.getContext('2d');
  const cursorLayer = $('cursorLayer');
  const statusEl = $('status');
  const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#9333ea', '#0891b2', '#db2777', '#1e293b'];

  const params = new URLSearchParams(location.search);
  // localStorage can throw (blocked cookies / private mode quotas); a name
  // preference must never take the whole board down with it.
  const storage = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };
  const state = {
    mode: 'connecting', // 'live' | 'demo' | 'connecting'
    myId: 'me',
    room: params.get('room') || randomRoomCode(),
    name: storage.get('collab-name') || 'Guest-' + Math.floor(1000 + Math.random() * 9000),
    color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
    tool: 'pen',
    strokeColor: '#2563eb',
    width: 4,
    strokes: [],          // committed strokes (server log, or local in demo)
    members: new Map(),   // id -> {id, name, color}
    cursors: new Map(),   // id -> DOM element
    current: null,        // in-progress stroke being drawn locally
    ws: null,
    reconnectDelay: 1000,
    demoTimers: [],
    pixelRatio: 1,        // canvas bitmap px per CSS px (for stroke width)
    activePointerId: null,
    botStrokes: 0,
  };

  function randomRoomCode() {
    return Math.random().toString(36).slice(2, 8);
  }

  // ---------- rendering ----------
  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return; // layout not settled yet
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    state.pixelRatio = dpr;
    if (canvas.width === w && canvas.height === h) return; // e.g. iOS URL bar
    canvas.width = w;
    canvas.height = h;
    redraw();
  }

  function drawStroke(c, stroke, w, h) {
    const pts = stroke.points.map((p) => ({ x: p.x * w, y: p.y * h }));
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    // Width is in CSS px; the bitmap is scaled by devicePixelRatio, so an
    // unscaled width renders hair-thin (near-invisible) on retina phones.
    c.lineWidth = stroke.width * state.pixelRatio;
    c.strokeStyle = stroke.color;
    c.fillStyle = stroke.color;
    if (stroke.tool === 'eraser') c.globalCompositeOperation = 'destination-out';
    c.beginPath();
    if (pts.length < 2) pts.push(pts[0]); // shape tool, pointer not moved yet
    if (stroke.tool === 'rect') {
      c.strokeRect(pts[0].x, pts[0].y, pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    } else if (stroke.tool === 'circle') {
      const rx = Math.abs(pts[1].x - pts[0].x) / 2;
      const ry = Math.abs(pts[1].y - pts[0].y) / 2;
      c.ellipse((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2, rx, ry, 0, 0, Math.PI * 2);
      c.stroke();
    } else {
      c.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 1) c.lineTo(pts[0].x + 0.01, pts[0].y + 0.01); // dot
      for (const p of pts.slice(1)) c.lineTo(p.x, p.y);
      c.stroke();
    }
    c.restore();
  }

  function redraw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of state.strokes) drawStroke(ctx, s, canvas.width, canvas.height);
    if (state.current) drawStroke(ctx, state.current, canvas.width, canvas.height);
  }

  function renderPresence() {
    const list = $('presenceList');
    list.innerHTML = '';
    for (const m of state.members.values()) {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = m.color;
      li.append(dot, document.createTextNode(m.name + (m.id === state.myId ? ' (you)' : '')));
      list.appendChild(li);
    }
  }

  function showCursor(id, x, y) {
    const member = state.members.get(id);
    if (!member || id === state.myId) return;
    let el = state.cursors.get(id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'remote-cursor';
      el.innerHTML = '<span class="pointer">➤</span><span class="tag"></span>';
      el.querySelector('.pointer').style.color = member.color;
      const tag = el.querySelector('.tag');
      tag.style.background = member.color;
      tag.textContent = member.name;
      cursorLayer.appendChild(el);
      state.cursors.set(id, el);
    }
    el.style.left = x * 100 + '%';
    el.style.top = y * 100 + '%';
  }

  function removeCursor(id) {
    const el = state.cursors.get(id);
    if (el) el.remove();
    state.cursors.delete(id);
  }

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'status status-' + kind;
  }

  // ---------- drawing input ----------
  function toNormalized(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  }

  let lastCursorSent = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (state.activePointerId !== null) return; // ignore extra fingers
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    state.activePointerId = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* not fatal */ }
    state.current = {
      tool: state.tool,
      color: state.strokeColor,
      width: state.width,
      points: [toNormalized(e)],
    };
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (state.current && e.pointerId !== state.activePointerId) return;
    const p = toNormalized(e);
    const now = Date.now();
    if (state.mode === 'live' && now - lastCursorSent > 50) {
      lastCursorSent = now;
      send({ type: 'cursor', x: p.x, y: p.y });
    }
    if (!state.current) return;
    if (state.tool === 'pen' || state.tool === 'eraser') {
      if (state.current.points.length < 2000) state.current.points.push(p);
    } else {
      state.current.points[1] = p; // shape endpoint follows the pointer
    }
    redraw();
  });
  function finishStroke(e, commit) {
    if (e.pointerId !== state.activePointerId) return;
    state.activePointerId = null;
    if (!state.current) return;
    const stroke = state.current;
    state.current = null;
    if (!commit) { redraw(); return; } // pointercancel: drop the partial
    if (stroke.tool !== 'pen' && stroke.tool !== 'eraser' && stroke.points.length < 2) {
      stroke.points.push({ ...stroke.points[0] });
    }
    commitStroke(stroke);
  }
  canvas.addEventListener('pointerup', (e) => finishStroke(e, true));
  canvas.addEventListener('pointercancel', (e) => finishStroke(e, false));

  function commitStroke(stroke) {
    if (state.mode === 'live') {
      // Optimistic local echo with a temp id; replaced by the server's
      // canonical copy (with its sequence id) when the broadcast returns.
      state.strokes.push({ ...stroke, id: 'tmp-' + Date.now(), authorId: state.myId });
      redraw();
      send({ type: 'stroke', stroke });
    } else {
      state.strokes.push({ ...stroke, id: 'local-' + Date.now() + '-' + state.strokes.length, authorId: state.myId });
      redraw();
    }
  }

  // ---------- toolbar ----------
  $('toolGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    state.tool = btn.dataset.tool;
    document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b === btn));
  });
  const swatches = $('swatches');
  for (const color of PALETTE) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.background = color;
    b.title = color;
    b.addEventListener('click', () => {
      state.strokeColor = color;
      $('colorInput').value = color;
    });
    swatches.appendChild(b);
  }
  $('colorInput').addEventListener('input', (e) => { state.strokeColor = e.target.value; });
  $('widthInput').addEventListener('input', (e) => {
    state.width = Number(e.target.value);
    $('widthValue').textContent = e.target.value;
  });

  $('undoBtn').addEventListener('click', () => {
    if (state.mode === 'live') { send({ type: 'undo' }); return; }
    for (let i = state.strokes.length - 1; i >= 0; i--) {
      if (state.strokes[i].authorId === state.myId) { state.strokes.splice(i, 1); break; }
    }
    redraw();
  });
  $('clearBtn').addEventListener('click', () => {
    if (state.mode === 'live') { send({ type: 'clear' }); return; }
    state.strokes = [];
    redraw();
  });
  $('exportBtn').addEventListener('click', () => {
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const c = out.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, out.width, out.height);
    c.drawImage(canvas, 0, 0);
    const a = document.createElement('a');
    a.download = 'collab-canvas-' + state.room + '.png';
    if (out.toBlob) {
      out.toBlob((blob) => {
        if (!blob) { a.href = out.toDataURL('image/png'); a.click(); return; }
        a.href = URL.createObjectURL(blob);
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }, 'image/png');
    } else {
      a.href = out.toDataURL('image/png');
      a.click();
    }
  });
  $('copyLinkBtn').addEventListener('click', async () => {
    const url = location.origin + location.pathname + '?room=' + encodeURIComponent(state.room);
    try {
      await navigator.clipboard.writeText(url);
      setStatus('Invite link copied', state.mode === 'live' ? 'live' : 'demo');
    } catch {
      window.prompt('Copy this invite link:', url);
    }
  });
  $('joinBtn').addEventListener('click', () => {
    const room = $('roomInput').value.trim();
    const name = $('nameInput').value.trim();
    if (name) { state.name = name; storage.set('collab-name', name); }
    if (room) state.room = room;
    history.replaceState(null, '', '?room=' + encodeURIComponent(state.room));
    connect(); // (re)join live; falls back to demo if no server answers
  });

  // ---------- live mode ----------
  function send(obj) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(obj));
  }

  // Hosts that can only serve static files: there is no WebSocket server to
  // connect to, so go straight to demo instead of failing first.
  function isStaticHost() {
    return location.protocol === 'file:' ||
      /(^|\.)github\.io$/i.test(location.hostname || '');
  }

  function connect() {
    stopDemo();
    if (state.ws) { try { state.ws.close(); } catch { /* ignore */ } state.ws = null; }
    if (isStaticHost() || params.get('demo') === '1') { startDemo(); return; }
    state.mode = 'connecting';
    setStatus('Connecting…', 'demo');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try {
      ws = new WebSocket(proto + '//' + location.host);
    } catch {
      startDemo();
      return;
    }
    state.ws = ws;
    let welcomed = false;
    // Never hang in "Connecting…": if no welcome arrives quickly (static
    // host, proxy, dead server), fall back to the fully usable demo board.
    const fallbackTimer = setTimeout(() => {
      if (!welcomed && state.ws === ws) {
        try { ws.close(); } catch { /* ignore */ }
        startDemo();
      }
    }, 2500);

    ws.addEventListener('open', () => {
      send({ type: 'join', room: state.room, name: state.name, color: state.color });
    });
    ws.addEventListener('message', (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      switch (msg.type) {
        case 'welcome': {
          welcomed = true;
          clearTimeout(fallbackTimer);
          state.mode = 'live';
          state.myId = msg.clientId;
          state.reconnectDelay = 1000;
          state.strokes = msg.strokes; // resync: replay the server log
          state.members = new Map(msg.members.map((m) => [m.id, m]));
          $('demoBadge').hidden = true;
          $('modeHint').textContent = 'Live room "' + state.room + '". Share the invite link — anyone with it joins this board.';
          setStatus('● Live — room ' + state.room, 'live');
          renderPresence();
          redraw();
          break;
        }
        case 'member-joined':
          state.members.set(msg.member.id, msg.member);
          renderPresence();
          break;
        case 'member-left':
          state.members.delete(msg.clientId);
          removeCursor(msg.clientId);
          renderPresence();
          break;
        case 'stroke': {
          // Replace our optimistic temp copy with the canonical stroke.
          const tmp = state.strokes.findIndex((s) => s.id.startsWith('tmp-') && msg.stroke.authorId === state.myId);
          if (tmp >= 0) state.strokes.splice(tmp, 1);
          if (!state.strokes.some((s) => s.id === msg.stroke.id)) state.strokes.push(msg.stroke);
          redraw();
          break;
        }
        case 'undo':
          state.strokes = state.strokes.filter((s) => s.id !== msg.strokeId);
          redraw();
          break;
        case 'clear':
          state.strokes = [];
          redraw();
          break;
        case 'cursor':
          showCursor(msg.clientId, msg.x, msg.y);
          break;
        case 'error':
          console.warn('Server error:', msg.error);
          break;
      }
    });
    ws.addEventListener('close', () => {
      if (state.ws !== ws) return; // superseded by a newer connect()
      clearTimeout(fallbackTimer);
      if (!welcomed) { startDemo(); return; } // no server -> instant demo
      state.mode = 'connecting';
      setStatus('Connection lost — reconnecting…', 'offline');
      setTimeout(connect, state.reconnectDelay);
      state.reconnectDelay = Math.min(state.reconnectDelay * 2, 15000);
    });
    ws.addEventListener('error', () => ws.close());
  }

  // ---------- demo mode (simulated collaborators, clearly labeled) ----------
  const BOTS = [
    { id: 'bot-ada', name: 'Ada (simulated)', color: '#dc2626' },
    { id: 'bot-ben', name: 'Ben (simulated)', color: '#16a34a' },
  ];

  function startDemo() {
    stopDemo(); // idempotent: timeout + close must not double the timers
    state.mode = 'demo';
    state.myId = 'me';
    state.members = new Map([
      ['me', { id: 'me', name: state.name, color: state.color }],
      ...BOTS.map((b) => [b.id, b]),
    ]);
    $('demoBadge').hidden = false;
    $('modeHint').textContent =
      'Demo mode: no server connection, so two simulated collaborators draw with you. ' +
      'Run `npm install && npm start` and open this page from the server for real multiplayer.';
    setStatus('Demo mode (simulated collaborators)', 'demo');
    renderPresence();
    redraw();

    let t = 0;
    const tick = setInterval(() => {
      t += 0.04;
      showCursor('bot-ada', 0.5 + 0.32 * Math.cos(t), 0.35 + 0.18 * Math.sin(t * 1.3));
      showCursor('bot-ben', 0.5 + 0.36 * Math.sin(t * 0.7), 0.68 + 0.14 * Math.cos(t * 1.1));
    }, 60);
    state.demoTimers.push(tick);

    // Bots add a few finished strokes, like collaborators would, then stop
    // so they never scribble over the user's own drawing indefinitely.
    let step = 0;
    const draw = setInterval(() => {
      if (state.botStrokes >= 4) { clearInterval(draw); return; }
      state.botStrokes += 1;
      step += 1;
      const bot = BOTS[step % BOTS.length];
      const yBase = 0.25 + 0.12 * (step % 4);
      const points = [];
      for (let i = 0; i <= 40; i++) {
        points.push({ x: 0.15 + 0.7 * (i / 40), y: yBase + 0.04 * Math.sin(i / 5 + step) });
      }
      state.strokes.push({
        id: 'bot-' + Date.now(), authorId: bot.id,
        tool: 'pen', color: bot.color, width: 3, points,
      });
      redraw();
    }, 5000);
    state.demoTimers.push(draw);
  }

  function stopDemo() {
    for (const id of state.demoTimers) clearInterval(id);
    state.demoTimers = [];
    for (const id of [...state.cursors.keys()]) removeCursor(id);
  }

  // ---------- init ----------
  $('roomInput').value = state.room;
  $('nameInput').value = state.name;
  try {
    history.replaceState(null, '', '?room=' + encodeURIComponent(state.room) + (params.get('demo') ? '&demo=1' : ''));
  } catch { /* file:// in some browsers */ }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 60));
  if (window.ResizeObserver) new ResizeObserver(resize).observe($('boardWrap'));
  resize();
  connect();
  // Fonts / wrapped toolbars can settle after first paint on phones.
  requestAnimationFrame(resize);
})();
