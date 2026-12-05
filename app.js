/* מצייר ומנחש – צד הלקוח */
const socket = io();
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const AVATARS = ['🐶','🐱','🦊','🐻','🐼','🐨','🐯','🦁','🐸','🐵','🐰','🐷','🦄','🐙','🦖','🐧','🐢','🦋'];
const COLORS = ['#000000','#7f7f7f','#ffffff','#e53935','#ff9800','#ffeb3b','#8bc34a','#2e7d32','#29b6f6','#1e40af','#8e24aa','#f06292','#8d5524','#ffcc99'];
const SIZES = [4, 10, 20, 36];

let key = localStorage.getItem('pkey') || Math.random().toString(36).slice(2) + Date.now().toString(36);
localStorage.setItem('pkey', key);
let myName = localStorage.getItem('pname') || '';
let myAvatar = localStorage.getItem('pavatar') || AVATARS[Math.floor(Math.random() * AVATARS.length)];
let roomCode = null;
let state = null;
let prevState = null;
let choices = null;
let muted = localStorage.getItem('muted') === '1';

// ---------- מסכים ----------
function show(id) { $$('.screen').forEach(s => s.classList.toggle('active', s.id === id)); }
function toast(text) {
  const t = $('#toast'); t.textContent = text; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------- מסך פתיחה ----------
$('#name').value = myName;
function renderAvatars() {
  $('#avatars').innerHTML = AVATARS.map(a => `<button type="button" class="${a === myAvatar ? 'sel' : ''}">${a}</button>`).join('');
  $$('#avatars button').forEach(b => b.onclick = () => { myAvatar = b.textContent; localStorage.setItem('pavatar', myAvatar); renderAvatars(); beep('click'); });
}
renderAvatars();

const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) {
  $('#joinInvite').classList.remove('hidden');
  $('#inviteCode').textContent = urlRoom.toUpperCase();
  $('#codeInput').value = urlRoom.toUpperCase();
}

function getName() {
  const n = $('#name').value.trim();
  if (!n) { toast('קודם כותבים שם 😊'); $('#name').focus(); return null; }
  myName = n; localStorage.setItem('pname', n);
  return n;
}
function afterEnter(res) {
  if (res.error) return toast(res.error);
  roomCode = res.code;
  sessionStorage.setItem('room', roomCode);
  history.replaceState(null, '', '?room=' + roomCode);
  unlockAudio();
}
$('#createBtn').onclick = () => { if (getName()) socket.emit('create', { name: myName, avatar: myAvatar, key }, afterEnter); };
const join = code => { if (getName() && code) socket.emit('join', { code, name: myName, avatar: myAvatar, key }, afterEnter); };
$('#joinBtn').onclick = () => { const c = $('#codeInput').value.trim(); if (!c) return toast('כתבו את קוד החדר'); join(c); };
$('#joinInviteBtn').onclick = () => join(urlRoom);
$('#codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('#joinBtn').click(); });

// חיבור מחדש אוטומטי (למשל כשהטאבלט נכנס למצב שינה)
socket.on('connect', () => {
  const saved = sessionStorage.getItem('room');
  if (saved && myName) socket.emit('join', { code: saved, name: myName, avatar: myAvatar, key }, res => {
    if (res.error) { sessionStorage.removeItem('room'); show('home'); } else roomCode = res.code;
  });
});

$$('.leaveBtn').forEach(b => b.onclick = () => {
  socket.emit('leave'); sessionStorage.removeItem('room'); state = null; roomCode = null;
  history.replaceState(null, '', location.pathname); show('home');
});

// ---------- חדר המתנה ----------
const inviteLink = () => location.origin + location.pathname + '?room=' + roomCode;
const inviteText = () => `🎨 בואו לשחק איתי "מצייר ומנחש"!\nקוד החדר: ${roomCode}\n${inviteLink()}`;
$('#copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText(inviteLink()); toast('הקישור הועתק! שלחו לחברים 📨'); }
  catch { prompt('העתיקו את הקישור:', inviteLink()); }
};
$('#waBtn').onclick = () => {
  // באייפון ובאנדרואיד – פותח ישר את וואטסאפ עם ההודעה
  const url = 'https://wa.me/?text=' + encodeURIComponent(inviteText());
  const w = window.open(url, '_blank', 'noopener');
  if (!w) location.href = url;
};
let selectedCats = [];
function sendSettings() {
  socket.emit('settings', {
    rounds: $('#setRounds').value, drawTime: $('#setTime').value, wordChoices: $('#setChoices').value,
    hints: $('#setHints').checked, customWords: $('#setCustom').value, onlyCustom: $('#setOnlyCustom').checked,
    categories: selectedCats,
  });
}
['#setRounds', '#setTime', '#setChoices', '#setHints', '#setOnlyCustom'].forEach(s => $(s).onchange = sendSettings);
$('#setCustom').oninput = () => { clearTimeout(sendSettings.t); sendSettings.t = setTimeout(sendSettings, 500); };
$('#startBtn').onclick = () => { unlockAudio(); socket.emit('start'); };

function renderLobby() {
  const isHost = state.hostId === key;
  $('#roomCode').textContent = state.code;
  $('#lobbyCount').textContent = state.players.length;
  $('#lobbyPlayers').innerHTML = state.players.map(p => `
    <div class="lobby-player ${p.id === key ? 'me' : ''}">
      ${p.id === state.hostId ? '<span class="crown">👑</span>' : ''}
      <div class="av">${esc(p.avatar)}</div><div class="nm">${esc(p.name)}</div>
    </div>`).join('');
  const s = state.settings;
  $('#setRounds').value = s.rounds; $('#setTime').value = s.drawTime; $('#setChoices').value = s.wordChoices;
  $('#setHints').checked = s.hints; $('#setOnlyCustom').checked = s.onlyCustom;
  if (document.activeElement !== $('#setCustom')) $('#setCustom').value = s.customWords;
  $('#settingsBox').classList.toggle('locked', !isHost);
  selectedCats = [...(s.categories || [])];
  const cats = state.allCategories || [];
  $('#cats').innerHTML = `<button class="cat ${selectedCats.length ? '' : 'on'}" data-id="">🎲 הכל</button>` +
    cats.map(c => `<button class="cat ${selectedCats.includes(c.id) ? 'on' : ''}" data-id="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</button>`).join('');
  $('#cats').classList.toggle('locked', !isHost);
  $$('#cats .cat').forEach(b => b.onclick = () => {
    const id = b.dataset.id;
    if (!id) selectedCats = [];
    else if (selectedCats.includes(id)) selectedCats = selectedCats.filter(x => x !== id);
    else selectedCats.push(id);
    if (selectedCats.length === cats.length) selectedCats = [];
    beep('click'); sendSettings();
  });
  $('#startBtn').classList.toggle('hidden', !isHost);
  $('#startBtn').disabled = state.players.length < 2;
  const host = state.players.find(p => p.id === state.hostId);
  $('#hostNote').textContent = isHost
    ? (state.players.length < 2 ? 'מחכים לעוד חברים... שלחו להם את הקוד!' : 'כולם כאן? לוחצים על "מתחילים"!')
    : `מחכים ש${host ? host.name : 'המארח/ת'} יתחיל/תתחיל את המשחק ⏳`;
}

// ---------- ציור ----------
const canvas = $('#canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const W = canvas.width, H = canvas.height;
let color = '#000000', size = SIZES[1], tool = 'brush';
let drawing = false, last = null, group = null;

function resetCanvas() { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H); }
resetCanvas();

function drawLine(o) {
  ctx.strokeStyle = o.c; ctx.lineWidth = o.s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(o.a * W, o.b * H); ctx.lineTo(o.x * W, o.y * H); ctx.stroke();
}
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function floodFill(o) {
  const sx = Math.floor(o.x * W), sy = Math.floor(o.y * H);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return;
  const img = ctx.getImageData(0, 0, W, H), d = img.data;
  const i0 = (sy * W + sx) * 4;
  const tr = d[i0], tg = d[i0 + 1], tb = d[i0 + 2];
  const [fr, fg, fb] = hexToRgb(o.c);
  if (Math.abs(tr - fr) + Math.abs(tg - fg) + Math.abs(tb - fb) < 10) return;
  const TOL = 90;
  const match = i => Math.abs(d[i] - tr) + Math.abs(d[i + 1] - tg) + Math.abs(d[i + 2] - tb) <= TOL;
  const seen = new Uint8Array(W * H);
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop(), x0 = stack.pop();
    let x = x0;
    while (x >= 0 && !seen[y * W + x] && match((y * W + x) * 4)) x--;
    x++;
    let up = false, down = false;
    while (x < W && !seen[y * W + x] && match((y * W + x) * 4)) {
      const p = y * W + x, i = p * 4;
      d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; d[i + 3] = 255; seen[p] = 1;
      if (y > 0) { const m = !seen[p - W] && match(i - W * 4); if (m && !up) { stack.push(x, y - 1); up = true; } else if (!m) up = false; }
      if (y < H - 1) { const m = !seen[p + W] && match(i + W * 4); if (m && !down) { stack.push(x, y + 1); down = true; } else if (!m) down = false; }
      x++;
    }
  }
  // הרחבה של פיקסל אחד כדי לכסות את קצוות הקו (anti-aliasing)
  const grow = seen.slice();
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const p = y * W + x;
    if (seen[p]) continue;
    if (seen[p - 1] || seen[p + 1] || seen[p - W] || seen[p + W]) {
      const i = p * 4;
      const lum = d[i] + d[i + 1] + d[i + 2];
      const tl = tr + tg + tb;
      if (Math.abs(lum - tl) < 400) { d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; grow[p] = 1; }
    }
  }
  ctx.putImageData(img, 0, 0);
}
function applyOp(o) { o.t === 'l' ? drawLine(o) : floodFill(o); }
function replay(ops) { resetCanvas(); ops.forEach(applyOp); }

socket.on('draw', applyOp);
socket.on('ops', replay);

const amDrawer = () => state && state.phase === 'drawing' && state.drawerId === key;
function pos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}
function emitOp(o) { applyOp(o); socket.emit('draw', o); }
canvas.addEventListener('pointerdown', e => {
  if (!amDrawer()) return;
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  group = Math.random().toString(36).slice(2, 10);
  const p = pos(e);
  if (tool === 'fill') { emitOp({ t: 'f', x: p.x, y: p.y, c: color, g: group }); beep('fill'); return; }
  drawing = true; last = p;
  emitOp({ t: 'l', a: p.x, b: p.y, x: p.x, y: p.y, c: tool === 'eraser' ? '#ffffff' : color, s: tool === 'eraser' ? size * 2 : size, g: group });
});
canvas.addEventListener('pointermove', e => {
  if (!drawing || !amDrawer()) return;
  e.preventDefault();
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of evs.length ? evs : [e]) {
    const p = pos(ev);
    if (Math.hypot((p.x - last.x) * W, (p.y - last.y) * H) < 2) continue;
    emitOp({ t: 'l', a: last.x, b: last.y, x: p.x, y: p.y, c: tool === 'eraser' ? '#ffffff' : color, s: tool === 'eraser' ? size * 2 : size, g: group });
    last = p;
  }
});
['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => canvas.addEventListener(ev, () => { drawing = false; }));

// כלים
$('#colors').innerHTML = COLORS.map(c => `<button class="color ${c === color ? 'active' : ''}" style="background:${c}" data-c="${c}"></button>`).join('');
$$('.color').forEach(b => b.onclick = () => {
  color = b.dataset.c; $$('.color').forEach(x => x.classList.toggle('active', x === b));
  if (tool === 'eraser') setTool('brush');
});
$('#sizes').innerHTML = SIZES.map(s => `<button class="size ${s === size ? 'active' : ''}" data-s="${s}"><span style="width:${Math.min(30, s)}px;height:${Math.min(30, s)}px"></span></button>`).join('');
$$('.size').forEach(b => b.onclick = () => { size = +b.dataset.s; $$('.size').forEach(x => x.classList.toggle('active', x === b)); });
function setTool(t) { tool = t; $$('[data-tool]').forEach(x => x.classList.toggle('active', x.dataset.tool === t)); }
$$('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
$('#undoBtn').onclick = () => socket.emit('undo');
$('#clearBtn').onclick = () => { if (confirm('למחוק את כל הציור?')) socket.emit('clear'); };
document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'z' && amDrawer()) { e.preventDefault(); socket.emit('undo'); } });

// ---------- צ'אט ----------
$('#chatForm').onsubmit = e => {
  e.preventDefault();
  const v = $('#chatInput').value.trim();
  if (!v) return;
  socket.emit('guess', v);
  $('#chatInput').value = '';
};
socket.on('chat', m => {
  const box = $('#messages');
  const div = document.createElement('div');
  div.className = 'msg ' + m.kind;
  div.innerHTML = m.name ? `${esc(m.avatar)} <b>${esc(m.name)}:</b> ${esc(m.text)}` : esc(m.text);
  const phone = matchMedia('(max-width: 700px)').matches;
  if (phone) { box.prepend(div); while (box.children.length > 150) box.lastChild.remove(); box.scrollTop = 0; }
  else { box.appendChild(div); while (box.children.length > 150) box.firstChild.remove(); box.scrollTop = box.scrollHeight; }
  if (m.kind === 'correct') { beep(m.who === key ? 'win' : 'correct'); if (m.who === key) confetti(); }
  if (m.kind === 'close') beep('close');
});
socket.on('toast', toast);

// ---------- בחירת מילה ----------
socket.on('chooseWord', list => { choices = list; render(); beep('turn'); });

// ---------- טיימר ----------
let endsAt = 0, total = 1;
setInterval(() => {
  if (!state) return;
  const left = Math.max(0, endsAt - Date.now());
  const sec = Math.ceil(left / 1000);
  $('#timerNum').textContent = state.phase === 'drawing' || state.phase === 'choosing' ? sec : '';
  $('#timer').style.setProperty('--p', (100 * left / total) + '%');
  $('#timer').classList.toggle('low', state.phase === 'drawing' && sec <= 10 && sec > 0);
  if (state.phase === 'drawing' && sec <= 5 && sec > 0 && sec !== setInterval.lastTick) { setInterval.lastTick = sec; beep('tick'); }
}, 200);

// ---------- מצב ----------
socket.on('state', s => {
  prevState = state; state = s;
  endsAt = Date.now() + s.timeLeft; total = s.phaseTotal || 1;
  if (s.phase !== 'choosing' || s.drawerId !== key) choices = null;
  if (prevState && prevState.phase !== s.phase) {
    if (s.phase === 'drawing' && s.drawerId !== key) beep('turn');
    if (s.phase === 'turnEnd') beep('end');
    if (s.phase === 'gameEnd') { beep('fanfare'); confetti(); }
    if (s.phase === 'drawing') { setTool('brush'); }
  }
  render();
});

function render() {
  if (!state) return;
  if (state.phase === 'lobby') { show('lobby'); renderLobby(); return; }
  show('game');
  const drawer = state.players.find(p => p.id === state.drawerId);
  const me = state.players.find(p => p.id === key);
  const isDrawer = state.drawerId === key;

  // שורה עליונה
  $('#roundLabel').textContent = state.phase === 'gameEnd' ? 'סוף המשחק' : `סיבוב ${state.round}/${state.rounds}`;
  let wa = '';
  if (state.phase === 'drawing' && state.word) {
    wa = `<span class="status-text">${isDrawer ? 'ציירו:' : 'המילה:'}</span><span class="word-big">${esc(state.word)}</span><span class="word-emoji">${esc(state.emoji)}</span>`;
  } else if (state.phase === 'drawing' && state.hint) {
    const letters = state.hint.filter(c => c !== ' ').length;
    wa = `<div class="hint">${state.hint.map(c => c === ' ' ? '<span class="sp"></span>' : `<span class="ch ${c !== '_' ? 'rev' : ''}">${c !== '_' ? esc(c) : ''}</span>`).join('')}</div><span class="hint-count">(${letters} אותיות)</span>`;
  } else if (state.phase === 'choosing') {
    wa = `<span class="status-text">${isDrawer ? 'בחרו מילה לצייר! 👇' : `${esc(drawer?.name)} בוחר/ת מילה...`}</span>`;
  } else if (state.phase === 'turnEnd') {
    wa = `<span class="status-text">המילה הייתה:</span><span class="word-big">${esc(state.word)}</span><span class="word-emoji">${esc(state.emoji)}</span>`;
  } else if (state.phase === 'gameEnd') {
    wa = `<span class="word-big">🏆 הניצחון!</span>`;
  }
  if (state.category && (state.phase === 'drawing' || state.phase === 'turnEnd'))
    wa += `<span class="cat-badge">${esc(state.category.icon)} ${esc(state.category.name)}</span>`;
  $('#wordArea').innerHTML = wa;

  // שחקנים
  const ranked = [...state.players].sort((a, b) => b.score - a.score);
  $('#playersPanel').innerHTML = state.players.map(p => {
    const rank = ranked.indexOf(p) + 1;
    const cls = ['pl', p.guessed ? 'guessed' : '', p.id === state.drawerId ? 'drawing' : '', p.id === key ? 'me' : '', p.connected ? '' : 'off'].join(' ');
    const badge = p.id === state.drawerId ? '✏️' : p.guessed ? '✅' : p.id === state.hostId ? '👑' : '';
    return `<div class="${cls}"><span class="rank">#${rank}</span><span class="av">${esc(p.avatar)}</span>
      <div class="info"><div class="nm">${esc(p.name)}</div><div class="sc">${p.score} נקודות</div></div><span class="badge">${badge}</span></div>`;
  }).join('');

  // כלים
  const noTools = !isDrawer || state.phase !== 'drawing';
  $('#tools').classList.toggle('disabled', noTools);
  $('.board').classList.toggle('no-tools', noTools);
  canvas.style.cursor = amDrawer() ? (tool === 'fill' ? 'cell' : 'crosshair') : 'default';

  // צ'אט
  const input = $('#chatInput');
  if (state.phase === 'drawing' && isDrawer) { input.disabled = true; input.placeholder = 'תורך לצייר! ✏️'; }
  else if (state.phase === 'drawing' && me?.guessed) { input.disabled = false; input.placeholder = 'ניחשת! 🎉 אפשר לדבר עם מי שניחש'; }
  else { input.disabled = false; input.placeholder = 'הניחוש שלי...'; }

  // שכבה מעל הלוח
  const ov = $('#overlay');
  let html = '';
  if (state.phase === 'choosing') {
    if (isDrawer && choices) {
      html = `<h2>תורך לצייר! איזו מילה?</h2><div class="choices">${choices.map((c, i) =>
        `<button class="choice" data-i="${i}"><span class="em">${esc(c.e || '✏️')}</span>${esc(c.w)}${c.cat ? `<span class="cn">${esc(c.cat.icon)} ${esc(c.cat.name)}</span>` : ''}</button>`).join('')}</div>`;
    } else {
      html = `<div class="big-emoji">${esc(drawer?.avatar || '🎨')}</div><h2>${esc(drawer?.name)} בוחר/ת מילה...</h2><div class="sub">תכף מתחילים לנחש! 🤔</div>`;
    }
  } else if (state.phase === 'turnEnd' && state.lastTurn) {
    const t = state.lastTurn;
    const reason = t.reason === 'all' ? '🎉 כולם ניחשו!' : t.reason === 'drawerLeft' ? 'הצייר/ת יצא/ה מהמשחק' : '⏰ נגמר הזמן!';
    html = `<div class="sub">${reason}</div><div>המילה הייתה:</div>
      <div class="reveal-emoji">${esc(t.emoji)}</div><div class="reveal-word">${esc(t.word)}</div>
      <ul class="results">${t.results.map(r => `<li><span>${esc(r.avatar)} ${esc(r.name)}</span><span class="${r.points ? 'pts' : 'zero'}">+${r.points}</span></li>`).join('')}</ul>`;
  } else if (state.phase === 'gameEnd' && state.ranking) {
    const r = state.ranking;
    const pod = (p, n) => p ? `<div class="pod p${n}"><div class="av">${esc(p.avatar)}</div><div class="nm">${esc(p.name)}</div><div class="sc">${p.score}</div><div class="block">${n}</div></div>` : '';
    const isHost = state.hostId === key;
    html = `<h2>🏆 כל הכבוד לכולם! 🏆</h2>
      <div class="podium">${pod(r[1], 2)}${pod(r[0], 1)}${pod(r[2], 3)}</div>
      ${r.length > 3 ? `<div class="rest">${r.slice(3).map((p, i) => `${i + 4}. ${esc(p.avatar)} ${esc(p.name)} – ${p.score}`).join(' · ')}</div>` : ''}
      ${isHost ? `<div class="row"><button class="btn btn-green" id="againBtn">🔄 משחק חדש</button><button class="btn btn-blue" id="lobbyBtn">⚙️ להגדרות</button></div>`
               : '<div class="sub">מחכים למארח/ת שיתחיל/תתחיל משחק חדש...</div>'}`;
  }
  ov.innerHTML = html;
  ov.classList.toggle('hidden', !html);
  $$('.choice').forEach(b => b.onclick = () => { socket.emit('choose', +b.dataset.i); choices = null; beep('click'); });
  const again = $('#againBtn'); if (again) again.onclick = () => socket.emit('start');
  const lob = $('#lobbyBtn'); if (lob) lob.onclick = () => socket.emit('toLobby');
}

// ---------- צלילים ----------
let actx = null;
function unlockAudio() { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch {} }
document.addEventListener('pointerdown', unlockAudio);
document.addEventListener('touchend', unlockAudio);
// חזרה מהרקע (מסך נעול / מעבר לוואטסאפ) – מתחברים מחדש מיד
document.addEventListener('visibilitychange', () => { if (!document.hidden && !socket.connected) socket.connect(); });
window.addEventListener('pageshow', e => { if (e.persisted && !socket.connected) socket.connect(); });
function tone(freq, start, dur, type = 'sine', vol = 0.15) {
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, actx.currentTime + start);
  g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + start + dur);
  o.connect(g).connect(actx.destination); o.start(actx.currentTime + start); o.stop(actx.currentTime + start + dur);
}
function beep(kind) {
  if (muted || !actx) return;
  const S = {
    click: () => tone(600, 0, 0.08, 'triangle', 0.08),
    tick: () => tone(880, 0, 0.08, 'square', 0.05),
    close: () => { tone(500, 0, 0.1, 'triangle'); tone(560, 0.1, 0.12, 'triangle'); },
    correct: () => { tone(660, 0, 0.12); tone(880, 0.1, 0.18); },
    win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.2, 'triangle', 0.18)),
    turn: () => { tone(440, 0, 0.12, 'triangle'); tone(660, 0.12, 0.2, 'triangle'); },
    end: () => { tone(500, 0, 0.15, 'triangle'); tone(380, 0.15, 0.25, 'triangle'); },
    fill: () => tone(300, 0, 0.1, 'sine', 0.1),
    fanfare: () => [523, 523, 523, 659, 784, 659, 784].forEach((f, i) => tone(f, i * 0.13, 0.22, 'triangle', 0.18)),
  };
  try { S[kind] && S[kind](); } catch {}
}
function updateMute() { $('#muteBtn').textContent = muted ? '🔇' : '🔊'; }
$('#muteBtn').onclick = () => { muted = !muted; localStorage.setItem('muted', muted ? '1' : '0'); updateMute(); unlockAudio(); };
updateMute();

function confetti() {
  const box = $('#confetti');
  const items = ['🎉', '⭐', '🎈', '✨', '🌟', '🎊'];
  for (let i = 0; i < 30; i++) {
    const s = document.createElement('span');
    s.className = 'conf';
    s.textContent = items[i % items.length];
    s.style.left = Math.random() * 100 + 'vw';
    s.style.animationDuration = 1.8 + Math.random() * 1.8 + 's';
    s.style.animationDelay = Math.random() * 0.5 + 's';
    box.appendChild(s);
    setTimeout(() => s.remove(), 4500);
  }
}
