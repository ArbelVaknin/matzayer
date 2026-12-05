// שרת המשחק "מצייר ומנחש" – ציור וניחוש מילים בעברית
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Server } = require('socket.io');
const { CATEGORIES } = require('./words');
const CAT_BY_ID = Object.fromEntries(CATEGORIES.map(c => [c.id, c]));
const CUSTOM_CAT = { id: 'custom', name: 'המילים שלנו', icon: '⭐' };
const CAT_LIST = CATEGORIES.map(c => ({ id: c.id, name: c.name, icon: c.icon, count: c.words.length }));

const PORT = process.env.PORT || 3000;
const PUBLIC = __dirname;
const MAX_PLAYERS = 12;
const CHOOSE_TIME = 15;      // שניות לבחירת מילה
const TURN_END_TIME = 6;     // שניות להצגת התוצאה בין תורות
const RECONNECT_GRACE = 120; // שניות להתחבר מחדש בלי לאבד ניקוד (טלפון שנכנס למצב שינה)

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
};

// כל הקבצים נמצאים באותה תיקייה; מגישים רק את קבצי המשחק לדפדפן
const PUBLIC_FILES = new Set(['index.html', 'app.js', 'style.css', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png']);
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(req.url.split('?')[0]); } catch { p = '/'; }
  const name = p === '/' ? 'index.html' : p.replace(/^\//, '');
  if (!PUBLIC_FILES.has(name)) { res.writeHead(404); return res.end('Not found'); }
  const file = path.join(PUBLIC, name);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});
const io = new Server(server, { maxHttpBufferSize: 1e6, pingTimeout: 30000 });

// ---------- עזרי עברית ----------
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
function norm(s) {
  return String(s || '').normalize('NFC')
    .replace(/[֑-ׇ]/g, '')            // ניקוד וטעמים
    .replace(/[ךםןףץ]/g, c => FINALS[c])         // אותיות סופיות
    .replace(/["'׳״\-־_.,!?;:()]/g, '')          // גרש, מקף וסימני פיסוק
    .replace(/\s+/g, ' ').trim().toLowerCase();
}
// השוואה "סלחנית" – מתעלמת מ-י/ו (כתיב מלא/חסר) ומרווחים
const loose = s => norm(s).replace(/[יו\s]/g, '');

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function checkGuess(guess, entry) {
  const g = norm(guess), lg = loose(guess);
  if (!g) return 'no';
  const forms = [entry.w, ...entry.alts];
  for (const f of forms) {
    const nf = norm(f), lf = loose(f);
    if (g === nf || g === 'ה' + nf || g === 'ה' + nf.replace(/ /g, ' ה')) return 'yes';
    if (lg === lf || lg === 'ה' + lf) return 'yes';
  }
  for (const f of forms) {
    const lf = loose(f);
    if (lf.length >= 3 && (lev(lg, lf) <= 1 || lev(lg.replace(/^ה/, ''), lf) <= 1)) return 'close';
  }
  return 'no';
}

// ---------- חדרים ----------
const rooms = new Map();
const sockets = new Map(); // socket.id -> { code, key }

function makeCode() {
  let c;
  do { c = String(1000 + Math.floor(Math.random() * 9000)); } while (rooms.has(c));
  return c;
}

function newRoom(hostKey) {
  const room = {
    code: makeCode(), hostId: hostKey, players: [],
    settings: { rounds: 3, drawTime: 80, wordChoices: 3, hints: true, customWords: '', onlyCustom: false, categories: [] },
    phase: 'lobby', round: 0, queue: [], drawerId: null, entry: null, choices: [],
    used: new Set(), ops: [], hint: [], timers: [], endsAt: 0, phaseTotal: 0,
    guessCount: 0, lastTurn: null, ranking: null,
  };
  rooms.set(room.code, room);
  return room;
}

const clean = (s, n) => String(s || '').replace(/[<>]/g, '').trim().slice(0, n);
const getPlayer = (room, key) => room.players.find(p => p.id === key);
const connected = room => room.players.filter(p => p.connected);
const clearTimers = room => { room.timers.forEach(clearTimeout); room.timers = []; };
const later = (room, sec, fn) => room.timers.push(setTimeout(fn, sec * 1000));

function customList(room) {
  return [...new Set(room.settings.customWords.split(/[,\n،]+/).map(s => clean(s, 30)).filter(Boolean))]
    .slice(0, 300).map(w => ({ w, alts: [], e: '', cat: 'custom' }));
}

function pickChoices(room) {
  const n = room.settings.wordChoices;
  const custom = customList(room);
  const cats = room.settings.categories.length ? room.settings.categories.map(id => CAT_BY_ID[id]) : CATEGORIES;
  const seen = new Set();
  const fromCats = cats.flatMap(c => c.words).filter(e => !seen.has(e.w) && seen.add(e.w));
  let pool = room.settings.onlyCustom && custom.length >= n ? custom : [...fromCats, ...custom.filter(e => !seen.has(e.w))];
  let fresh = pool.filter(e => !room.used.has(e.w));
  if (fresh.length < n) { room.used.clear(); fresh = pool; }
  const out = [];
  while (out.length < n && fresh.length) out.push(fresh.splice(Math.floor(Math.random() * fresh.length), 1)[0]);
  return out;
}

function stateFor(room, key) {
  const isDrawer = key === room.drawerId;
  const me = getPlayer(room, key);
  const showWord = room.entry && (isDrawer || room.phase === 'turnEnd' || (me && me.guessed));
  return {
    code: room.code, hostId: room.hostId, me: key, phase: room.phase,
    round: room.round, rounds: room.settings.rounds, drawerId: room.drawerId,
    settings: room.settings,
    players: room.players.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.score, guessed: p.guessed, connected: p.connected })),
    word: showWord ? room.entry.w : null,
    emoji: showWord ? room.entry.e : null,
    hint: room.phase === 'drawing' ? room.hint : null,
    category: room.entry && room.phase !== 'gameEnd' ? catInfo(room.entry.cat) : null,
    allCategories: CAT_LIST,
    timeLeft: Math.max(0, room.endsAt - Date.now()), phaseTotal: room.phaseTotal,
    lastTurn: room.phase === 'turnEnd' ? room.lastTurn : null,
    ranking: room.phase === 'gameEnd' ? room.ranking : null,
  };
}

function catInfo(id) {
  const c = id === 'custom' ? CUSTOM_CAT : CAT_BY_ID[id];
  return c ? { name: c.name, icon: c.icon } : null;
}

function broadcast(room) {
  for (const p of room.players) if (p.connected && p.sid) io.to(p.sid).emit('state', stateFor(room, p.id));
}
function sysMsg(room, text, kind = 'system') { io.to(room.code).emit('chat', { kind, text }); }

// ---------- מהלך המשחק ----------
function startGame(room) {
  clearTimers(room);
  room.players = room.players.filter(p => p.connected);
  room.players.forEach(p => { p.score = 0; p.guessed = false; });
  room.round = 1; room.used.clear();
  room.queue = room.players.map(p => p.id);
  sysMsg(room, '🎉 המשחק התחיל! בהצלחה לכולם');
  nextTurn(room);
}

function nextTurn(room) {
  clearTimers(room);
  room.entry = null; room.ops = []; room.hint = []; room.drawerId = null;
  room.players.forEach(p => { p.guessed = false; p.turnPoints = 0; });
  io.to(room.code).emit('ops', []);
  if (connected(room).length < 2) return backToLobby(room, 'צריך לפחות 2 שחקנים כדי להמשיך 🙂');

  while (room.queue.length && !getPlayer(room, room.queue[0])?.connected) room.queue.shift();
  if (!room.queue.length) {
    room.round++;
    if (room.round > room.settings.rounds) return endGame(room);
    room.queue = connected(room).map(p => p.id);
    sysMsg(room, `🔔 סיבוב ${room.round} מתוך ${room.settings.rounds}`);
  }
  room.drawerId = room.queue.shift();
  room.phase = 'choosing';
  room.choices = pickChoices(room);
  room.phaseTotal = CHOOSE_TIME * 1000;
  room.endsAt = Date.now() + room.phaseTotal;
  const drawer = getPlayer(room, room.drawerId);
  io.to(drawer.sid).emit('chooseWord', room.choices.map(e => ({ w: e.w, e: e.e, cat: catInfo(e.cat) })));
  later(room, CHOOSE_TIME, () => chooseWord(room, 0));
  broadcast(room);
}

function chooseWord(room, i) {
  if (room.phase !== 'choosing') return;
  clearTimers(room);
  room.entry = room.choices[i] || room.choices[0];
  room.used.add(room.entry.w);
  room.phase = 'drawing';
  room.guessCount = 0;
  room.ops = [];
  room.hint = [...room.entry.w].map(ch => (ch === ' ' ? ' ' : '_'));
  const total = room.settings.drawTime;
  room.phaseTotal = total * 1000;
  room.endsAt = Date.now() + room.phaseTotal;
  const drawer = getPlayer(room, room.drawerId);
  sysMsg(room, `✏️ ${drawer.name} מצייר/ת עכשיו!`);

  if (room.settings.hints) {
    const letters = [...room.entry.w].map((c, idx) => (c === ' ' ? -1 : idx)).filter(i => i >= 0);
    const maxReveal = Math.max(0, Math.min(Math.floor(letters.length / 2), 3));
    const shuffled = letters.sort(() => Math.random() - 0.5).slice(0, maxReveal);
    shuffled.forEach((pos, k) => {
      const at = total * (0.45 + (0.4 * k) / Math.max(1, maxReveal));
      later(room, at, () => {
        if (room.phase !== 'drawing') return;
        room.hint[pos] = room.entry.w[pos];
        broadcast(room);
      });
    });
  }
  later(room, total, () => endTurn(room, 'time'));
  broadcast(room);
}

function endTurn(room, reason) {
  if (room.phase !== 'drawing' && room.phase !== 'choosing') return;
  clearTimers(room);
  const drawer = getPlayer(room, room.drawerId);
  room.phase = 'turnEnd';
  if (!room.entry) room.entry = room.choices[0];
  room.lastTurn = {
    reason, word: room.entry.w, emoji: room.entry.e, drawerName: drawer ? drawer.name : '',
    results: room.players.map(p => ({ name: p.name, avatar: p.avatar, points: p.turnPoints || 0 }))
      .sort((a, b) => b.points - a.points),
  };
  room.phaseTotal = TURN_END_TIME * 1000;
  room.endsAt = Date.now() + room.phaseTotal;
  sysMsg(room, `המילה הייתה: ${room.entry.w} ${room.entry.e}`, 'reveal');
  later(room, TURN_END_TIME, () => nextTurn(room));
  broadcast(room);
}

function endGame(room) {
  clearTimers(room);
  room.phase = 'gameEnd'; room.drawerId = null; room.entry = null;
  room.ranking = [...room.players].sort((a, b) => b.score - a.score)
    .map(p => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.score }));
  room.endsAt = 0;
  broadcast(room);
}

function backToLobby(room, msg) {
  clearTimers(room);
  room.phase = 'lobby'; room.drawerId = null; room.entry = null; room.round = 0; room.ops = [];
  room.players = room.players.filter(p => p.connected);
  room.players.forEach(p => { p.guessed = false; });
  if (msg) sysMsg(room, msg);
  broadcast(room);
}

function handleGuess(room, player, text) {
  const isDrawer = player.id === room.drawerId;
  if (room.phase === 'drawing' && !isDrawer && !player.guessed) {
    const r = checkGuess(text, room.entry);
    if (r === 'yes') {
      player.guessed = true;
      room.guessCount++;
      const left = Math.max(0, room.endsAt - Date.now()) / room.phaseTotal;
      const bonus = [50, 30, 15][room.guessCount - 1] || 0;
      const pts = Math.round(60 + 140 * left) + bonus;
      player.score += pts; player.turnPoints = pts;
      const drawer = getPlayer(room, room.drawerId);
      if (drawer) { drawer.score += 40; drawer.turnPoints = (drawer.turnPoints || 0) + 40; }
      io.to(room.code).emit('chat', { kind: 'correct', text: `🎉 ${player.name} ניחש/ה נכון! (+${pts})`, who: player.id });
      const others = connected(room).filter(p => p.id !== room.drawerId);
      if (others.every(p => p.guessed)) endTurn(room, 'all');
      else {
        // אחרי ניחוש – הזמן מתקצר כדי שהמשחק יזרום
        const remaining = room.endsAt - Date.now();
        if (room.guessCount === 1 && remaining > 30000) {
          clearTimers(room);
          room.endsAt = Date.now() + 30000;
          later(room, 30, () => endTurn(room, 'time'));
          // רמזים שנותרו
          if (room.settings.hints) {
            const hidden = room.hint.map((c, i) => (c === '_' ? i : -1)).filter(i => i >= 0);
            if (hidden.length > 2) later(room, 15, () => {
              if (room.phase !== 'drawing') return;
              const pos = hidden[Math.floor(Math.random() * hidden.length)];
              room.hint[pos] = room.entry.w[pos]; broadcast(room);
            });
          }
        }
        broadcast(room);
      }
      return;
    }
    if (r === 'close') io.to(player.sid).emit('chat', { kind: 'close', text: `🔥 "${text}" – כמעט! ממש קרוב!` });
  }
  if (room.phase === 'drawing' && isDrawer) return; // הצייר לא כותב בצ'אט
  const msg = { kind: 'msg', name: player.name, avatar: player.avatar, text };
  if (room.phase === 'drawing' && player.guessed) {
    // מי שכבר ניחש מדבר רק עם מי שניחש (שלא יגלה את המילה)
    msg.kind = 'guessedOnly';
    for (const p of room.players) if (p.connected && (p.guessed || p.id === room.drawerId)) io.to(p.sid).emit('chat', msg);
    return;
  }
  io.to(room.code).emit('chat', msg);
}

function removePlayer(room, key) {
  const idx = room.players.findIndex(p => p.id === key);
  if (idx < 0) return;
  const [p] = room.players.splice(idx, 1);
  sysMsg(room, `👋 ${p.name} יצא/ה מהמשחק`);
  afterLeave(room, key);
}

function afterLeave(room, key) {
  if (!room.players.some(p => p.connected)) { clearTimers(room); rooms.delete(room.code); return; }
  if (!getPlayer(room, room.hostId)) room.hostId = connected(room)[0].id;
  if (room.phase !== 'lobby' && room.phase !== 'gameEnd' && connected(room).length < 2)
    return backToLobby(room, 'נשאר רק שחקן אחד – חוזרים לחדר ההמתנה');
  if (key === room.drawerId && (room.phase === 'drawing' || room.phase === 'choosing')) {
    if (room.phase === 'choosing') { clearTimers(room); return nextTurn(room); }
    return endTurn(room, 'drawerLeft');
  }
  if (room.phase === 'drawing') {
    const others = connected(room).filter(p => p.id !== room.drawerId);
    if (others.length && others.every(p => p.guessed)) return endTurn(room, 'all');
  }
  broadcast(room);
}

// ---------- חיבורים ----------
io.on('connection', socket => {
  const ctx = () => {
    const s = sockets.get(socket.id); if (!s) return {};
    const room = rooms.get(s.code); if (!room) return {};
    return { room, player: getPlayer(room, s.key) };
  };

  function enter(room, data, ack) {
    const key = clean(data.key, 40) || Math.random().toString(36).slice(2);
    let p = getPlayer(room, key);
    if (p && p.sid && p.sid !== socket.id) { sockets.delete(p.sid); }
    if (p) {
      p.sid = socket.id; p.connected = true;
      if (p.leaveTimer) { clearTimeout(p.leaveTimer); p.leaveTimer = null; }
    } else {
      if (room.players.length >= MAX_PLAYERS) return ack({ error: 'החדר מלא 😕' });
      p = { id: key, sid: socket.id, name: clean(data.name, 16) || 'שחקן', avatar: clean(data.avatar, 8) || '🐶',
        score: 0, guessed: false, turnPoints: 0, connected: true };
      room.players.push(p);
      if (room.phase !== 'lobby' && room.phase !== 'gameEnd') room.queue.push(p.id);
      sysMsg(room, `👋 ${p.name} הצטרף/ה!`, 'join');
    }
    sockets.set(socket.id, { code: room.code, key });
    socket.join(room.code);
    ack({ ok: true, code: room.code, key });
    socket.emit('ops', room.ops);
    if (room.phase === 'choosing' && key === room.drawerId)
      socket.emit('chooseWord', room.choices.map(e => ({ w: e.w, e: e.e, cat: catInfo(e.cat) })));
    broadcast(room);
  }

  socket.on('create', (data = {}, ack = () => {}) => {
    const room = newRoom(clean(data.key, 40));
    enter(room, data, ack);
    room.hostId = sockets.get(socket.id)?.key || room.hostId;
    broadcast(room);
  });

  socket.on('join', (data = {}, ack = () => {}) => {
    const room = rooms.get(clean(data.code, 6).replace(/\D/g, ''));
    if (!room) return ack({ error: 'לא מצאנו חדר עם הקוד הזה 🤔' });
    enter(room, data, ack);
  });

  socket.on('settings', (s = {}) => {
    const { room, player } = ctx();
    if (!room || room.hostId !== player?.id || room.phase !== 'lobby') return;
    const pick = (v, ok, d) => (ok.includes(Number(v)) ? Number(v) : d);
    room.settings = {
      rounds: pick(s.rounds, [1, 2, 3, 4, 5], room.settings.rounds),
      drawTime: pick(s.drawTime, [60, 80, 100, 120], room.settings.drawTime),
      wordChoices: pick(s.wordChoices, [3, 4], room.settings.wordChoices),
      hints: !!s.hints,
      customWords: String(s.customWords || '').slice(0, 5000),
      onlyCustom: !!s.onlyCustom,
      categories: Array.isArray(s.categories) ? [...new Set(s.categories.filter(id => CAT_BY_ID[id]))] : [],
    };
    broadcast(room);
  });

  socket.on('start', () => {
    const { room, player } = ctx();
    if (!room || room.hostId !== player?.id) return;
    if (room.phase !== 'lobby' && room.phase !== 'gameEnd') return;
    if (connected(room).length < 2) return socket.emit('toast', 'צריך לפחות 2 שחקנים 🙂');
    startGame(room);
  });

  socket.on('toLobby', () => {
    const { room, player } = ctx();
    if (room && room.hostId === player?.id && room.phase === 'gameEnd') backToLobby(room);
  });

  socket.on('choose', i => {
    const { room, player } = ctx();
    if (room && player && player.id === room.drawerId) chooseWord(room, Number(i) || 0);
  });

  socket.on('guess', text => {
    const { room, player } = ctx();
    text = clean(text, 60);
    if (room && player && text) handleGuess(room, player, text);
  });

  const canDraw = () => { const { room, player } = ctx(); return room && player && room.phase === 'drawing' && player.id === room.drawerId ? room : null; };
  const num = v => (typeof v === 'number' && isFinite(v) ? Math.min(1.2, Math.max(-0.2, v)) : 0);
  const color = c => (/^#[0-9a-fA-F]{6}$/.test(c) ? c : '#000000');

  socket.on('draw', op => {
    const room = canDraw(); if (!room || !op || room.ops.length > 60000) return;
    let o;
    if (op.t === 'l') o = { t: 'l', a: num(op.a), b: num(op.b), x: num(op.x), y: num(op.y), c: color(op.c), s: Math.min(60, Math.max(1, Number(op.s) || 4)), g: String(op.g).slice(0, 12) };
    else if (op.t === 'f') o = { t: 'f', x: num(op.x), y: num(op.y), c: color(op.c), g: String(op.g).slice(0, 12) };
    else return;
    room.ops.push(o);
    socket.to(room.code).emit('draw', o);
  });

  socket.on('undo', () => {
    const room = canDraw(); if (!room || !room.ops.length) return;
    const g = room.ops[room.ops.length - 1].g;
    room.ops = room.ops.filter(o => o.g !== g);
    io.to(room.code).emit('ops', room.ops);
  });

  socket.on('clear', () => {
    const room = canDraw(); if (!room) return;
    room.ops = [];
    io.to(room.code).emit('ops', []);
  });

  socket.on('leave', () => {
    const { room, player } = ctx();
    sockets.delete(socket.id);
    if (room && player) { socket.leave(room.code); removePlayer(room, player.id); }
  });

  socket.on('disconnect', () => {
    const { room, player } = ctx();
    sockets.delete(socket.id);
    if (!room || !player || player.sid !== socket.id) return;
    player.connected = false;
    // המארח/ת מקבל/ת 20 שניות לחזור (למשל אחרי שליחת קישור בוואטסאפ) לפני שהכתר עובר
    setTimeout(() => {
      if (!player.connected && room.hostId === player.id && rooms.get(room.code) === room && connected(room).length) {
        room.hostId = connected(room)[0].id; broadcast(room);
      }
    }, 20000);
    player.leaveTimer = setTimeout(() => { if (!player.connected && rooms.get(room.code) === room) removePlayer(room, player.id); }, RECONNECT_GRACE * 1000);
    afterLeave(room, player.id);
  });
});

server.listen(PORT, () => {
  console.log(`\n🎨  המשחק רץ!  פתחו בדפדפן:  http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) for (const n of list || [])
    if (n.family === 'IPv4' && !n.internal) console.log(`📱  מטלפונים/טאבלטים באותה רשת Wi-Fi:  http://${n.address}:${PORT}`);
  console.log('');
});

module.exports = { checkGuess, norm };
