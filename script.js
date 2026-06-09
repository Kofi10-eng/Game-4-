const socket = io();
let state = { room:null, challenge:null };
const $ = id => document.getElementById(id);
const home = $('home'), game = $('game'), homeMsg = $('homeMsg');
function show(el){ home.classList.remove('active'); game.classList.remove('active'); el.classList.add('active'); }
function msg(t){ homeMsg.textContent = t || ''; }
function emitAck(event, data){ return new Promise(resolve => socket.emit(event, data, resolve)); }
$('createBtn').onclick = async () => {
  const name = $('nameInput').value.trim() || 'Player';
  const res = await emitAck('room:create', { name });
  if(!res.ok) return msg(res.message);
  state.room = res.room; show(game); render();
};
$('joinBtn').onclick = async () => {
  const name = $('nameInput').value.trim() || 'Player';
  const code = $('codeInput').value.trim().toUpperCase();
  const res = await emitAck('room:join', { name, code });
  if(!res.ok) return msg(res.message || 'Room not found');
  state.room = res.room; show(game); render();
};
$('copyBtn').onclick = () => navigator.clipboard?.writeText(state.room?.code || '');
$('startBtn').onclick = async () => { const r = await emitAck('round:start', {}); if(!r.ok) alert(r.message); };
$('endBtn').onclick = async () => { const r = await emitAck('game:end', {}); if(!r.ok) alert(r.message); };
$('rushBtn').onclick = async () => { const r = await emitAck('rush:start', {}); if(!r.ok) alert(r.message); };
document.querySelectorAll('.answer').forEach(inp => {
  inp.addEventListener('input', () => socket.emit('answer:update', { category: inp.dataset.cat, value: inp.value }));
});
socket.on('room:update', room => { state.room = room; show(game); render(); });
socket.on('rush:started', rush => { $('rushBox').textContent = `🚨 ${rush.by} rushed!`; });
socket.on('round:results', rows => renderResults(rows));
socket.on('game:ended', room => { state.room = room; render(); alert('Game ended! Final table is shown.'); });
socket.on('challenge:popup', challenge => { state.challenge = challenge; renderChallenge(); });
function render(){
  const r = state.room; if(!r) return;
  $('roomCode').textContent = r.code;
  $('letter').textContent = r.letter || '?';
  $('usedLetters').textContent = r.usedLetters?.length ? r.usedLetters.join(', ') : 'none';
  $('statusText').textContent = r.status === 'playing' ? 'Round in progress' : r.status === 'results' ? 'Results ready' : r.status === 'ended' ? 'Game ended' : 'Start when everyone has joined';
  if(!r.rush) $('rushBox').textContent = '--';
  $('players').innerHTML = (r.players||[]).sort((a,b)=>b.score-a.score).map((p,i)=>`<div class="player"><b>${i+1}. ${escapeHtml(p.name)}</b><span class="score">${p.score} pts</span><br>${p.connected?'online':'offline'}</div>`).join('');
  renderResults(r.submissions || []);
}
function renderResults(rows){
  if(!rows?.length){ $('results').innerHTML = '<p>No results yet.</p>'; return; }
  $('results').innerHTML = rows.map(row => `<div class="resultRow"><h3>${escapeHtml(row.playerName)} <span class="score">+${row.total}</span></h3>${['name','animal','place','object'].map(cat => { const v=row.validations[cat]; return `<div class="cat"><b>${cat}</b><br>${escapeHtml(row.answers[cat]||'—')} · ${v.reason} · <strong>+${row.points[cat]}</strong><br><button class="challengeBtn" onclick="challenge('${row.playerId}','${cat}')">Challenge / vote</button></div>` }).join('')}</div>`).join('');
}
window.challenge = async (targetPlayerId, category) => { const r = await emitAck('challenge:create', { targetPlayerId, category }); if(!r.ok) alert(r.message); };
function renderChallenge(){
  const c = state.challenge; if(!c) return;
  $('challengeModal').classList.remove('hidden');
  $('challengeText').innerHTML = `<b>${escapeHtml(c.challengerName)}</b> challenged <b>${escapeHtml(c.targetName)}</b><br>${c.category}: <b>${escapeHtml(c.answer||'blank')}</b>`;
  const votes = Object.values(c.votes||{}); $('challengeVotes').textContent = `Count it: ${votes.filter(v=>v==='count').length} · Reject: ${votes.filter(v=>v==='reject').length}`;
  $('challengeMsg').textContent='';
}
$('voteCount').onclick = async () => vote('count'); $('voteReject').onclick = async () => vote('reject'); $('closeChallenge').onclick = () => $('challengeModal').classList.add('hidden');
async function vote(vote){ const r = await emitAck('challenge:vote', { challengeId: state.challenge?.id, vote }); if(!r.ok) $('challengeMsg').textContent = r.message; }
function escapeHtml(s){ return String(s??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
