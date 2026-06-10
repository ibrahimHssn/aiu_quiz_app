'use strict';

const http = require('http');
const HOST = process.env.QUIZ_HOST || 'localhost';
const PORT = Number(process.env.QUIZ_PORT || 3000);
const STUDENTS = Number(process.env.STUDENTS || 100);
const ADMIN_PIN = String(process.env.ADMIN_PIN || '1234');

function request(method, path, body) {
  const data = body ? JSON.stringify(body) : '';
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = http.request({ host: HOST, port: PORT, path, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', c => raw += c);
      res.on('end', () => {
        let payload = {};
        try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = { raw }; }
        if (res.statusCode >= 400) reject(new Error(payload.error || `HTTP ${res.statusCode}`));
        else resolve({ payload, ms: Date.now() - started });
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}

function openSse(playerId) {
  return new Promise(resolve => {
    const started = Date.now();
    const req = http.request({ host: HOST, port: PORT, path: `/events?role=player&playerId=${encodeURIComponent(playerId)}`, method: 'GET', headers: { Accept: 'text/event-stream' } }, res => {
      res.on('data', chunk => {
        if (String(chunk).includes('data:')) resolve({ req, ms: Date.now() - started });
      });
      res.on('error', () => {});
    });
    req.on('error', () => resolve({ req: null, ms: null }));
    req.end();
    setTimeout(() => resolve({ req, ms: null }), 2500);
  });
}

async function main() {
  console.log(`Load test: ${STUDENTS} students against http://${HOST}:${PORT}`);
  const login = await request('POST', '/api/admin/login', { pin: ADMIN_PIN });
  const token = login.payload.token;
  await request('POST', '/api/admin/action', { token, action: 'resetPlayers', payload: {} });
  await request('POST', '/api/admin/action', { token, action: 'setSettings', payload: { requireStudentCode: true, enforceStudentRoster: false, maxPlayers: Math.max(STUDENTS + 10, 120), lockJoinAfterStart: false } });

  const joins = await Promise.allSettled(Array.from({ length: STUDENTS }, (_, i) => request('POST', '/api/join', {
    name: `Load Student ${String(i + 1).padStart(3, '0')}`,
    team: 'Load Test',
    studentCode: `LT-${String(i + 1).padStart(3, '0')}`
  })));
  const okJoins = joins.filter(x => x.status === 'fulfilled');
  const players = okJoins.map(x => x.value.payload.playerId).filter(Boolean);
  const joinMs = okJoins.map(x => x.value.ms);
  console.log(`Join: ${players.length}/${STUDENTS}, avg ${avg(joinMs)}ms, max ${Math.max(...joinMs)}ms`);

  const sses = await Promise.all(players.map(openSse));
  console.log(`Realtime connections opened: ${sses.filter(x => x.req).length}/${players.length}`);

  await request('POST', '/api/admin/action', { token, action: 'startCurrent', payload: {} });
  const st = await request('GET', `/api/state?role=display&t=${Date.now()}`);
  const q = st.payload.currentQuestion;
  if (!q) throw new Error('No current question after start.');
  const answers = await Promise.allSettled(players.map((playerId, i) => request('POST', '/api/player/answer', { playerId, questionId: q.id, optionIndex: i % q.options.length })));
  const okAnswers = answers.filter(x => x.status === 'fulfilled');
  const answerMs = okAnswers.map(x => x.value.ms);
  console.log(`Answers: ${okAnswers.length}/${players.length}, avg ${avg(answerMs)}ms, max ${Math.max(...answerMs)}ms`);
  const failed = answers.filter(x => x.status === 'rejected').slice(0, 5).map(x => x.reason.message);
  if (failed.length) console.log('Sample errors:', failed);
  for (const s of sses) if (s.req) s.req.destroy();
  console.log('Done. إذا كانت النتائج 100/100 وبدون أخطاء، الجهاز والشبكة جاهزان مبدئيا.');
}

function avg(list) { return list.length ? Math.round(list.reduce((a,b)=>a+b,0) / list.length) : 0; }
main().catch(err => { console.error('Load test failed:', err.message); process.exit(1); });
