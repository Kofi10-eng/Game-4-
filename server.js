const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/health', (_req, res) => res.json({ ok: true }));

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const CATEGORIES = ['name', 'animal', 'place', 'object'];
const rooms = new Map();

function norm(v) {
  return String(v || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function title(v) { return String(v || '').trim().replace(/\w\S*/g, s => s[0].toUpperCase() + s.slice(1).toLowerCase()); }
function readList(file, fallback = []) {
  const candidates = [path.join(__dirname, 'data', file), path.join(__dirname, file)];
  let values = [];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      values = fs.readFileSync(p, 'utf8').split(/\r?\n/).map(norm).filter(Boolean);
      break;
    }
  }
  fallback.forEach(x => values.push(norm(x)));
  return new Set(values.filter(Boolean));
}

const nameDB = readList('names.txt', ['kofi','kwame','john','james','sarah','michael','david','mary','mensah','sarpong','smith','johnson','ama','yaa','abena','akua','emmanuel']);
const animalDB = readList('animals.txt', ['gerbil','gecko','giraffe','gazelle','gibbon','gorilla','goat','gannet','guinea pig','lion','tiger','cat','dog','monkey','elephant','zebra','kangaroo','koala']);
const objectDB = readList('objects.txt', ['kite','kites','ink','iron','kettle','keyboard','kayak','knife','key','nikon camera','cat food','camera','phone','laptop','table','chair','bottle','book','pen','pencil','guitar','football','lantern','toothbrush','mug','cup']);
const placeDB = readList('places.txt', ['frankfurt','frankfurt am main','spain','ghana','germany','france','london','manchester','colchester','bexleyheath','accra','kumasi','lagos','abuja','gaborone','gauteng','gujarat','greater accra','ashanti region','ontario','quebec','california','essex','gabasawa']);

const dbs = { name: nameDB, animal: animalDB, place: placeDB, object: objectDB };
const blockedPlaceWords = new Set(['street','road','avenue','lane','drive','close','shop','store','mall','market','restaurant','mcdonalds','tesco','asda','aldi','lidl','airport','stadium','terminal','station','hotel','building']);
const typoCache = new Map();

function distance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      rowMin = Math.min(rowMin, dp[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return dp[a.length][b.length];
}
function findTypo(category, value) {
  const key = `${category}:${value}`;
  if (typoCache.has(key)) return typoCache.get(key);
  const db = dbs[category];
  let best = null;
  let bestD = 3;
  const first = value[0];
  for (const item of db) {
    if (!item || item[0] !== first) continue;
    if (Math.abs(item.length - value.length) > 2) continue;
    const d = distance(value, item, 2);
    if (d < bestD) { bestD = d; best = item; if (d === 1) break; }
  }
  const result = best && bestD <= 2 ? best : null;
  typoCache.set(key, result);
  return result;
}
function validate(category, raw, letter) {
  const value = norm(raw);
  if (!value) return { valid: false, canonical: '', typo: false, reason: 'Blank answer' };
  if (!value.startsWith(norm(letter))) return { valid: false, canonical: value, typo: false, reason: `Must start with ${letter}` };
  if (category === 'place') {
    for (const word of value.split(/[\s-]+/)) {
      if (blockedPlaceWords.has(word)) return { valid: false, canonical: value, typo: false, reason: 'Streets, shops, buildings and businesses do not count' };
    }
  }
  const db = dbs[category];
  let candidates = [value];
  if (value.endsWith('s')) candidates.push(value.slice(0, -1));
  if (value.endsWith('es')) candidates.push(value.slice(0, -2));
  for (const c of candidates) {
    if (db.has(c)) return { valid: true, canonical: c, typo: false, reason: 'Valid answer' };
  }
  const typo = findTypo(category, value);
  if (typo) return { valid: true, canonical: typo, typo: true, reason: `Spelling close to ${title(typo)}` };
  return { valid: false, canonical: value, typo: false, reason: `Not a recognised ${category}` };
}
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join(''); } while (rooms.has(code));
  return code;
}
function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    status: room.status,
    letter: room.letter,
    usedLetters: room.usedLetters,
    rush: room.rush,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected })),
    submissions: room.results || []
  };
}
function emitRoom(room) { io.to(room.code).emit('room:update', publicRoom(room)); }
function scoreRoom(room) {
  const rows = [];
  const validations = new Map();
  const counts = {};
  for (const player of room.players.values()) {
    const answers = player.answers || {};
    for (const cat of CATEGORIES) {
      const v = validate(cat, answers[cat], room.letter);
      validations.set(`${player.id}:${cat}`, v);
      if (v.valid) counts[`${cat}:${v.canonical}`] = (counts[`${cat}:${v.canonical}`] || 0) + 1;
    }
  }
  for (const player of room.players.values()) {
    let roundTotal = 0;
    const row = { playerId: player.id, playerName: player.name, answers: {}, points: {}, validations: {}, total: 0 };
    for (const cat of CATEGORIES) {
      const raw = (player.answers || {})[cat] || '';
      const v = validations.get(`${player.id}:${cat}`);
      let pts = 0;
      if (v.valid) {
        pts = counts[`${cat}:${v.canonical}`] > 1 ? 5 : 10;
        if (v.typo) pts = Math.max(0, pts - 1);
      }
      row.answers[cat] = raw;
      row.points[cat] = pts;
      row.validations[cat] = v;
      roundTotal += pts;
    }
    row.total = roundTotal;
    player.score += roundTotal;
    rows.push(row);
  }
  room.results = rows;
  room.status = 'results';
  room.rush = null;
}
function getRoom(code) { return rooms.get(String(code || '').trim().toUpperCase()); }

io.on('connection', socket => {
  socket.on('room:create', ({ name } = {}, cb) => {
    const code = makeCode();
    const player = { id: socket.id, name: String(name || 'Player').slice(0, 24), score: 0, connected: true, answers: {} };
    const room = { code, hostId: socket.id, status: 'lobby', letter: null, usedLetters: [], players: new Map([[socket.id, player]]), rush: null, results: [] };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    cb?.({ ok: true, code, room: publicRoom(room) });
    emitRoom(room);
  });

  socket.on('room:join', ({ code, name } = {}, cb) => {
    const room = getRoom(code);
    if (!room) return cb?.({ ok: false, message: 'Room not found' });
    const player = { id: socket.id, name: String(name || 'Player').slice(0, 24), score: 0, connected: true, answers: {} };
    room.players.set(socket.id, player);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    cb?.({ ok: true, code: room.code, room: publicRoom(room) });
    emitRoom(room);
  });

  socket.on('round:start', (_data = {}, cb) => {
    const room = getRoom(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, message: 'No room' });
    if (room.hostId !== socket.id) return cb?.({ ok: false, message: 'Only host can start' });
    const available = LETTERS.filter(l => !room.usedLetters.includes(l));
    if (!available.length) return cb?.({ ok: false, message: 'All letters used' });
    const letter = available[Math.floor(Math.random() * available.length)];
    room.letter = letter;
    room.usedLetters.push(letter);
    room.status = 'playing';
    room.results = [];
    room.rush = null;
    for (const p of room.players.values()) p.answers = {};
    cb?.({ ok: true, letter });
    emitRoom(room);
  });

  socket.on('answer:update', ({ category, value } = {}) => {
    const room = getRoom(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || room.status !== 'playing') return;
    if (!CATEGORIES.includes(category)) return;
    player.answers[category] = String(value || '').slice(0, 60);
    emitRoom(room);
  });

  socket.on('rush:start', (_data = {}, cb) => {
    const room = getRoom(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || room.status !== 'playing') return cb?.({ ok: false, message: 'No active round' });
    const complete = CATEGORIES.every(cat => norm(player.answers?.[cat]));
    if (!complete) return cb?.({ ok: false, message: 'Fill all 4 categories first' });
    if (room.rush) return cb?.({ ok: false, message: 'Rush already active' });
    room.rush = { by: player.name, endsAt: Date.now() + 5000 };
    io.to(room.code).emit('rush:started', room.rush);
    emitRoom(room);
    setTimeout(() => {
      const fresh = getRoom(room.code);
      if (!fresh || fresh.status !== 'playing' || !fresh.rush) return;
      scoreRoom(fresh);
      io.to(fresh.code).emit('round:results', fresh.results);
      emitRoom(fresh);
    }, 5200);
    cb?.({ ok: true });
  });

  socket.on('challenge:create', ({ targetPlayerId, category } = {}, cb) => {
    const room = getRoom(socket.data.roomCode);
    if (!room || room.status !== 'results') return cb?.({ ok: false, message: 'No results to challenge' });
    if (!CATEGORIES.includes(category)) return cb?.({ ok: false, message: 'Invalid category' });
    const target = room.players.get(targetPlayerId);
    const challenger = room.players.get(socket.id);
    if (!target || !challenger) return cb?.({ ok: false, message: 'Player not found' });
    const challenge = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, targetPlayerId, targetName: target.name, category, answer: target.answers?.[category] || '', challengerId: socket.id, challengerName: challenger.name, votes: {} };
    room.challenge = challenge;
    io.to(room.code).emit('challenge:popup', challenge);
    cb?.({ ok: true });
  });

  socket.on('challenge:vote', ({ challengeId, vote } = {}, cb) => {
    const room = getRoom(socket.data.roomCode);
    if (!room?.challenge || room.challenge.id !== challengeId) return cb?.({ ok: false, message: 'Challenge not found' });
    if (room.challenge.challengerId === socket.id) return cb?.({ ok: false, message: 'Challenger cannot vote' });
    if (!['count', 'reject'].includes(vote)) return cb?.({ ok: false, message: 'Invalid vote' });
    room.challenge.votes[socket.id] = vote;
    io.to(room.code).emit('challenge:popup', room.challenge);
    cb?.({ ok: true });
  });

  socket.on('game:end', (_data = {}, cb) => {
    const room = getRoom(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, message: 'No room' });
    if (room.hostId !== socket.id) return cb?.({ ok: false, message: 'Only host can end game' });
    if (room.status === 'playing') scoreRoom(room);
    room.status = 'ended';
    io.to(room.code).emit('game:ended', publicRoom(room));
    emitRoom(room);
    cb?.({ ok: true });
  });

  socket.on('disconnect', () => {
    const room = getRoom(socket.data.roomCode);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (player) player.connected = false;
    setTimeout(() => {
      const still = getRoom(room.code);
      if (!still) return;
      const allGone = [...still.players.values()].every(p => !p.connected);
      if (allGone) rooms.delete(still.code); else emitRoom(still);
    }, 30000);
    emitRoom(room);
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`Category Rush running on port ${PORT}`));
