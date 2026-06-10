'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const ADMIN_PIN = String(process.env.ADMIN_PIN || '1234');
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const RESULTS_DIR = path.join(DATA_DIR, 'results');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');
const STATE_BACKUP_FILE = path.join(DATA_DIR, 'state-backup.json');
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(RESULTS_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function id(prefix = '') {
  return prefix + crypto.randomBytes(8).toString('hex');
}

function now() {
  return Date.now();
}

function defaultQuestions() {
  return [
    {
      id: id('q_'),
      category: 'Programming',
      text: 'ما هي نتيجة تنفيذ الكود: console.log(typeof null) في JavaScript؟',
      options: ['null', 'object', 'undefined', 'boolean'],
      correctIndex: 1,
      timeLimit: 25,
      points: 100,
      explanation: 'في JavaScript القيمة null لها typeof يساوي object لأسباب تاريخية في اللغة.'
    },
    {
      id: id('q_'),
      category: 'Networking',
      text: 'أي بروتوكول يستخدم غالبا لتحويل اسم النطاق مثل example.com إلى عنوان IP؟',
      options: ['HTTP', 'DNS', 'FTP', 'SMTP'],
      correctIndex: 1,
      timeLimit: 20,
      points: 100,
      explanation: 'DNS هو النظام المسؤول عن ترجمة أسماء النطاقات إلى عناوين IP.'
    },
    {
      id: id('q_'),
      category: 'Database',
      text: 'ما نوع العلاقة بين جدول الطلاب وجدول المواد إذا كان الطالب يستطيع دراسة أكثر من مادة والمادة يدرسها أكثر من طالب؟',
      options: ['واحد إلى واحد', 'واحد إلى متعدد', 'متعدد إلى متعدد', 'لا توجد علاقة'],
      correctIndex: 2,
      timeLimit: 30,
      points: 120,
      explanation: 'هذه علاقة متعدد إلى متعدد وتحتاج عادة إلى جدول وسيط.'
    },
    {
      id: id('q_'),
      category: 'Cyber Security',
      text: 'ما الهدف الأساسي من استخدام التشفير Encryption؟',
      options: ['زيادة سرعة الشبكة', 'حماية سرية البيانات', 'حذف الفيروسات', 'ضغط الملفات فقط'],
      correctIndex: 1,
      timeLimit: 20,
      points: 100,
      explanation: 'التشفير يحافظ على سرية البيانات بحيث لا يفهمها إلا من يملك المفتاح المناسب.'
    },
    {
      id: id('q_'),
      category: 'AI',
      text: 'أي مصطلح يصف تدريب نموذج على بيانات تحتوي على الإجابات الصحيحة مسبقا؟',
      options: ['Unsupervised Learning', 'Supervised Learning', 'Reinforcement Learning', 'Clustering'],
      correctIndex: 1,
      timeLimit: 25,
      points: 100,
      explanation: 'التعلم المراقب يستخدم بيانات تدريب تحتوي على المدخلات والنتائج الصحيحة.'
    }
  ];
}

function defaultState() {
  return {
    settings: {
      eventTitle: 'مسابقة اليوم العلمي',
      collegeName: 'كلية تكنولوجيا الحاسوب والمعلومات',
      strictDisconnect: false,
      leaderboardSize: 10,
      shareMessage: 'أنا {name} شاركت في {event} داخل {college} وحصلت على {score} نقطة والترتيب {rank}.',
      collegeLogoUrl: '',
      lockJoinAfterStart: true,
      requireStudentCode: false,
      enforceStudentRoster: false,
      showStudentInstructions: true,
      maxPlayers: 120,
      disconnectGraceMs: 7000
    },
    phase: 'lobby',
    currentIndex: 0,
    activeQuestionId: null,
    startedAt: null,
    endsAt: null,
    questions: defaultQuestions(),
    players: {},
    answers: {},
    studentRoster: {},
    history: [],
    meta: { createdAt: new Date().toISOString(), lastSnapshotAt: null }
  };
}

let state = loadState();
let adminTokens = new Set();
let sseClients = new Map();
let activeTimer = null;
let scoreDirty = true;
let leaderboardCache = null;
let cachedIps = [];
let cachedIpsAt = 0;
let saveQueued = false;
let broadcastTimer = null;
let stateVersion = 0;

function mergeStateWithDefaults(parsed) {
  const fresh = defaultState();
  const merged = Object.assign(fresh, parsed || {});
  merged.settings = Object.assign(fresh.settings, (parsed && parsed.settings) || {});
  if (merged.settings.collegeImageData && !merged.settings.collegeLogoUrl) {
    try {
      merged.settings.collegeLogoUrl = saveLogoDataUrl(merged.settings.collegeImageData);
    } catch (err) {
      console.warn('Could not migrate old college logo:', err.message);
    }
  }
  delete merged.settings.collegeImageData;
  merged.players = merged.players || {};
  merged.answers = merged.answers || {};
  merged.studentRoster = merged.studentRoster && typeof merged.studentRoster === 'object' ? merged.studentRoster : {};
  merged.history = Array.isArray(merged.history) ? merged.history : [];
  merged.meta = Object.assign(fresh.meta || {}, (parsed && parsed.meta) || {});
  return merged;
}

function loadState() {
  for (const file of [STATE_FILE, STATE_BACKUP_FILE]) {
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && Array.isArray(parsed.questions)) return mergeStateWithDefaults(parsed);
      }
    } catch (err) {
      console.error('Could not load state from ' + path.basename(file) + ':', err.message);
    }
  }
  const fresh = defaultState();
  saveState(fresh);
  return fresh;
}

function saveState(nextState = state) {
  try {
    const safeState = JSON.parse(JSON.stringify(nextState));
    if (safeState.settings) delete safeState.settings.collegeImageData;
    const tmp = STATE_FILE + '.tmp';
    if (fs.existsSync(STATE_FILE)) {
      try { fs.copyFileSync(STATE_FILE, STATE_BACKUP_FILE); } catch {}
    }
    fs.writeFileSync(tmp, JSON.stringify(safeState, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.error('Could not save state:', err.message);
  }
}

function saveStateSoon(delay = 75) {
  if (saveQueued) return;
  saveQueued = true;
  setTimeout(() => {
    saveQueued = false;
    saveState();
  }, delay);
}

function safeStateCopy() {
  const safeState = JSON.parse(JSON.stringify(state));
  if (safeState.settings) delete safeState.settings.collegeImageData;
  return safeState;
}

function snapshotState(label = 'manual') {
  try {
    const clean = String(label || 'snapshot').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'snapshot';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(SNAPSHOTS_DIR, `${stamp}-${clean}.json`);
    const payload = safeStateCopy();
    payload.snapshot = { label: clean, createdAt: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    state.meta = state.meta || {};
    state.meta.lastSnapshotAt = new Date().toISOString();
    return path.basename(file);
  } catch (err) {
    console.error('Could not create snapshot:', err.message);
    return null;
  }
}

function snapshotCount() {
  try { return fs.readdirSync(SNAPSHOTS_DIR).filter(x => x.endsWith('.json')).length; }
  catch { return 0; }
}

function rosterKey(code) {
  return normalizeKey(code).replace(/[^a-z0-9\-_.\/]+/gi, '');
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      out.push(cur.trim()); cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function parseStudentRosterText(text) {
  const raw = String(text || '').replace(/\r/g, '').trim();
  const roster = {};
  if (!raw) return roster;
  let rows = raw.split('\n').map(x => x.trim()).filter(Boolean);
  if (!rows.length) return roster;
  // Accept JSON array too: [{code,name,team}]
  if (raw.startsWith('[')) {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) throw new Error('ملف الطلاب JSON لازم يكون Array.');
    rows = arr.map(item => [item.code || item.studentCode, item.name, item.team || item.group || ''].join(','));
  }
  for (const line of rows) {
    const cols = parseCsvLine(line);
    if (!cols.length) continue;
    if (/^(code|studentcode|student_code|الكود|كود)$/i.test(cols[0])) continue;
    const code = String(cols[0] || '').trim();
    if (!code) continue;
    const key = rosterKey(code);
    if (!key) continue;
    roster[key] = {
      code,
      name: String(cols[1] || '').trim().slice(0, 80),
      team: String(cols[2] || '').trim().slice(0, 80),
      usedBy: '',
      joinedAt: null,
      disabled: false
    };
  }
  return roster;
}

function rosterArray() {
  const players = state.players || {};
  return Object.values(state.studentRoster || {}).sort((a, b) => String(a.code).localeCompare(String(b.code), 'en')).map(item => {
    const p = item.usedBy ? players[item.usedBy] : null;
    return Object.assign({}, item, {
      usedByName: p ? p.name : '',
      usedByActive: !!(p && !p.kicked)
    });
  });
}

function questionAnalytics() {
  const players = Object.values(state.players || {}).filter(p => !p.kicked);
  const totalPlayers = players.length;
  return (state.questions || []).map((q, index) => {
    const bucket = state.answers[q.id] || {};
    const optionCounts = (q.options || []).map(() => 0);
    let answered = 0, correct = 0, wrong = 0, disqualified = 0, totalResponse = 0, responseN = 0;
    const wrongCounts = (q.options || []).map(() => 0);
    for (const p of players) {
      const ans = bucket[p.id];
      if (!ans) continue;
      if (ans.disqualified) { disqualified++; continue; }
      if (Number.isInteger(ans.optionIndex)) {
        answered++;
        optionCounts[ans.optionIndex] = (optionCounts[ans.optionIndex] || 0) + 1;
        totalResponse += Number(ans.responseTimeMs || 0); responseN++;
        if (ans.isCorrect) correct++;
        else { wrong++; wrongCounts[ans.optionIndex] = (wrongCounts[ans.optionIndex] || 0) + 1; }
      }
    }
    let mostWrongIndex = null;
    let mostWrongCount = 0;
    wrongCounts.forEach((c, i) => { if (i !== Number(q.correctIndex) && c > mostWrongCount) { mostWrongCount = c; mostWrongIndex = i; } });
    return {
      questionId: q.id,
      number: index + 1,
      text: q.text,
      category: q.category || '',
      correctIndex: Number(q.correctIndex),
      totalPlayers,
      answered,
      notAnswered: Math.max(0, totalPlayers - answered - disqualified),
      correct,
      wrong,
      disqualified,
      correctRate: answered ? Math.round((correct / answered) * 100) : 0,
      optionCounts,
      mostWrongIndex,
      mostWrongCount,
      averageResponseMs: responseN ? Math.round(totalResponse / responseN) : null
    };
  });
}

function escapeHtmlServer(value) {
  return String(value ?? '').replace(/[&<>\"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function buildReportHtml() {
  recomputeScores();
  const settings = publicSettings();
  const leaders = leaderboard(9999);
  const analytics = questionAnalytics();
  const exportedAt = new Date().toLocaleString('ar-LY');
  const topRows = leaders.map(r => `<tr><td>${r.rank}</td><td>${escapeHtmlServer(r.name)}</td><td>${escapeHtmlServer(r.team || '')}</td><td>${r.score}</td><td>${r.correct}</td><td>${(r.totalResponseMs/1000).toFixed(2)}ث</td><td>${r.dq}</td></tr>`).join('');
  const analyticRows = analytics.map(a => `<tr><td>${a.number}</td><td>${escapeHtmlServer(a.category)}</td><td>${escapeHtmlServer(a.text)}</td><td>${a.answered}</td><td>${a.correct}</td><td>${a.wrong}</td><td>${a.correctRate}%</td><td>${a.averageResponseMs === null ? '-' : (a.averageResponseMs/1000).toFixed(2)+'ث'}</td></tr>`).join('');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تقرير المسابقة</title><style>
  body{font-family:Arial,Tahoma,sans-serif;margin:24px;color:#111;line-height:1.7} h1,h2{margin:.3em 0}.muted{color:#555}.header{display:flex;justify-content:space-between;gap:20px;align-items:flex-start;border-bottom:3px solid #111;padding-bottom:12px;margin-bottom:20px}.logo{max-width:90px;max-height:90px} table{width:100%;border-collapse:collapse;margin:12px 0 24px} th,td{border:1px solid #999;padding:7px 9px;text-align:right;vertical-align:top} th{background:#f0f3f8}.print{position:fixed;left:20px;top:20px}@media print{.print{display:none} body{margin:10mm}}
  </style></head><body><button class="print" onclick="window.print()">طباعة / حفظ PDF</button><div class="header"><div><h1>${escapeHtmlServer(settings.eventTitle || 'تقرير المسابقة')}</h1><div class="muted">${escapeHtmlServer(settings.collegeName || '')}</div><div class="muted">تاريخ التقرير: ${escapeHtmlServer(exportedAt)}</div><div class="muted">عدد المشاركين: ${Object.values(state.players||{}).filter(p=>!p.kicked).length}</div></div>${settings.collegeLogoUrl ? `<img class="logo" src="${settings.collegeLogoUrl.split('?')[0]}">` : ''}</div><h2>الترتيب النهائي</h2><table><thead><tr><th>الترتيب</th><th>الاسم</th><th>الفريق/الكلية</th><th>النقاط</th><th>صحيح</th><th>زمن الصحيح</th><th>DQ</th></tr></thead><tbody>${topRows || '<tr><td colspan="7">لا توجد نتائج.</td></tr>'}</tbody></table><h2>تحليل الأسئلة</h2><table><thead><tr><th>#</th><th>التصنيف</th><th>السؤال</th><th>إجابات</th><th>صحيح</th><th>خطأ</th><th>نسبة الصحيح</th><th>متوسط الزمن</th></tr></thead><tbody>${analyticRows || '<tr><td colspan="8">لا توجد أسئلة.</td></tr>'}</tbody></table><p class="muted">قاعدة فك التعادل: عند تساوي النقاط وعدد الإجابات الصحيحة، يفوز الأقل في مجموع زمن الإجابات الصحيحة، ثم الأسبق في الوصول للنتيجة النهائية.</p></body></html>`;
}

function parseQuestionsCsv(text) {
  const rows = String(text || '').replace(/\r/g, '').split('\n').map(x => x.trim()).filter(Boolean);
  if (!rows.length) throw new Error('ملف الأسئلة فارغ.');
  const questions = [];
  for (const line of rows) {
    const cols = parseCsvLine(line);
    if (/^(category|التصنيف)$/i.test(cols[0] || '') || /^(question|السؤال)$/i.test(cols[1] || '')) continue;
    const [category, text, a, b, c, d, correct, timeLimit, points, explanation] = cols;
    const opts = [a,b,c,d].filter(x => String(x||'').trim());
    if (!text || opts.length < 2) continue;
    let ci = String(correct || '').trim().toUpperCase();
    let correctIndex = ['A','B','C','D'].indexOf(ci);
    if (correctIndex < 0) correctIndex = Math.max(0, Number(ci || 1) - 1);
    questions.push(normalizeQuestion({ category, text, options: opts, correctIndex, timeLimit: Number(timeLimit || 30), points: Number(points || 100), explanation }));
  }
  if (!questions.length) throw new Error('لم يتم العثور على أسئلة صحيحة في CSV.');
  return questions;
}


function saveLogoDataUrl(dataUrl) {
  const raw = String(dataUrl || '');
  if (!raw) {
    for (const name of ['college-logo.png', 'college-logo.jpg', 'college-logo.jpeg', 'college-logo.webp']) {
      try { fs.unlinkSync(path.join(UPLOADS_DIR, name)); } catch {}
    }
    return '';
  }
  const m = raw.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new Error('صيغة الشعار غير مدعومة. استخدم PNG أو JPG أو WEBP.');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const buffer = Buffer.from(m[2], 'base64');
  if (!buffer.length || buffer.length > 3 * 1024 * 1024) throw new Error('حجم الشعار كبير. استخدم صورة أقل من 3MB.');
  const filename = 'college-logo.' + ext;
  for (const old of ['college-logo.png', 'college-logo.jpg', 'college-logo.jpeg', 'college-logo.webp']) {
    if (old !== filename) { try { fs.unlinkSync(path.join(UPLOADS_DIR, old)); } catch {} }
  }
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return '/uploads/' + filename + '?v=' + Date.now();
}

function publicSettings() {
  const out = Object.assign({}, state.settings || {});
  delete out.collegeImageData;
  return out;
}

function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || (req.socket && req.socket.remoteAddress) || 'unknown';
}

const rateBuckets = new Map();
function checkRateLimit(req, bucketName, limit, windowMs) {
  const key = bucketName + ':' + clientIp(req);
  const t = now();
  let bucket = rateBuckets.get(key);
  if (!bucket || t >= bucket.resetAt) {
    bucket = { count: 0, resetAt: t + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) throw new Error('طلبات كثيرة من نفس الجهاز. انتظر لحظات ثم حاول مرة أخرى.');
}
setInterval(() => {
  const t = now();
  for (const [key, bucket] of rateBuckets.entries()) {
    if (t >= bucket.resetAt + 60000) rateBuckets.delete(key);
  }
}, 60000);

function countPlayerSse(playerId) {
  let count = 0;
  for (const c of sseClients.values()) {
    if (c.role === 'player' && c.playerId === playerId) count += 1;
  }
  return count;
}

function activePlayerCount() {
  return Object.values(state.players).filter(p => !p.kicked).length;
}

function normalizeKey(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function diagnostics() {
  const players = Object.values(state.players || {});
  const t = now();
  const active = players.filter(p => !p.kicked);
  const connected = active.filter(p => !!p.connected || countPlayerSse(p.id) > 0);
  const recent = active.filter(p => Number(p.lastSeen || 0) && t - Number(p.lastSeen || 0) <= 15000);
  const stale = active.filter(p => !Number(p.lastSeen || 0) || t - Number(p.lastSeen || 0) > 30000);
  const latencies = active.map(p => Number(p.latencyMs || 0)).filter(n => n > 0 && n < 60000);
  const sseByRole = { admin: 0, display: 0, player: 0 };
  for (const c of sseClients.values()) sseByRole[c.role] = (sseByRole[c.role] || 0) + 1;
  return {
    sseClients: sseClients.size,
    sseByRole,
    activePlayers: active.length,
    connectedPlayers: connected.length,
    recentPlayers: recent.length,
    stalePlayers: stale.length,
    averageLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
    serverUptimeSec: Math.round(process.uptime()),
    stateSavedAt: fs.existsSync(STATE_FILE) ? fs.statSync(STATE_FILE).mtime.toISOString() : null,
    lastSnapshotAt: state.meta ? state.meta.lastSnapshotAt : null,
    snapshots: snapshotCount(),
    rosterSize: Object.keys(state.studentRoster || {}).length
  };
}

function markScoresDirty() {
  scoreDirty = true;
  leaderboardCache = null;
}

function cachedLocalIps() {
  const t = now();
  if (!cachedIpsAt || t - cachedIpsAt > 5000) {
    cachedIps = getLocalIps();
    cachedIpsAt = t;
  }
  return cachedIps;
}

function getLocalIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

function currentQuestion() {
  return state.questions[state.currentIndex] || null;
}

function ensureAnswerBucket(questionId) {
  if (!state.answers[questionId]) state.answers[questionId] = {};
  return state.answers[questionId];
}

function recomputeScores() {
  if (!scoreDirty) return;
  for (const p of Object.values(state.players)) {
    p.totalScore = 0;
    p.correctCount = 0;
    p.answeredCount = 0;
    p.disqualifiedCount = 0;
    p.totalCorrectResponseMs = 0;
    p.lastCorrectAt = null;
  }
  for (const q of state.questions) {
    const bucket = state.answers[q.id] || {};
    for (const [playerId, ans] of Object.entries(bucket)) {
      const p = state.players[playerId];
      if (!p) continue;
      if (ans.disqualified) {
        p.disqualifiedCount = (p.disqualifiedCount || 0) + 1;
        continue;
      }
      if (ans.optionIndex !== null && ans.optionIndex !== undefined) {
        p.answeredCount = (p.answeredCount || 0) + 1;
      }
      if (ans.isCorrect) {
        p.totalScore += Number(ans.points || 0);
        p.correctCount += 1;
        p.totalCorrectResponseMs += Number(ans.responseTimeMs || 0);
        if (!p.lastCorrectAt || Number(ans.answeredAt || 0) > p.lastCorrectAt) {
          p.lastCorrectAt = Number(ans.answeredAt || 0);
        }
      }
    }
  }
  scoreDirty = false;
}

function comparePlayers(a, b) {
  if ((b.totalScore || 0) !== (a.totalScore || 0)) return (b.totalScore || 0) - (a.totalScore || 0);
  if ((b.correctCount || 0) !== (a.correctCount || 0)) return (b.correctCount || 0) - (a.correctCount || 0);
  if ((a.totalCorrectResponseMs || 0) !== (b.totalCorrectResponseMs || 0)) return (a.totalCorrectResponseMs || 0) - (b.totalCorrectResponseMs || 0);
  if ((a.lastCorrectAt || 0) !== (b.lastCorrectAt || 0)) return (a.lastCorrectAt || 0) - (b.lastCorrectAt || 0);
  if ((a.joinedAt || 0) !== (b.joinedAt || 0)) return (a.joinedAt || 0) - (b.joinedAt || 0);
  return String(a.name).localeCompare(String(b.name), 'ar');
}

function leaderboard(limit) {
  recomputeScores();
  if (!leaderboardCache) {
    leaderboardCache = Object.values(state.players)
      .filter(p => !p.kicked)
      .sort(comparePlayers)
      .map((p, index) => ({
        rank: index + 1,
        id: p.id,
        name: p.name,
        team: p.team || '',
        score: p.totalScore || 0,
        correct: p.correctCount || 0,
        dq: p.disqualifiedCount || 0,
        totalResponseMs: p.totalCorrectResponseMs || 0,
        completionAt: p.lastCorrectAt || null,
        tieBreakNote: 'عند التساوي: الأسرع في مجموع زمن الإجابات الصحيحة يفوز، ثم الأسبق في الوصول للنتيجة.'
      }));
  }
  return leaderboardCache.slice(0, limit || state.settings.leaderboardSize || 10);
}

function questionTopCorrect(questionId) {
  const q = state.questions.find(item => item.id === questionId) || currentQuestion();
  if (!q) return null;
  const bucket = state.answers[questionId] || {};
  const candidates = Object.values(bucket)
    .filter(ans => ans && !ans.disqualified && ans.isCorrect)
    .sort((a, b) => {
      if ((a.responseTimeMs || 0) !== (b.responseTimeMs || 0)) return (a.responseTimeMs || 0) - (b.responseTimeMs || 0);
      if ((a.answeredAt || 0) !== (b.answeredAt || 0)) return (a.answeredAt || 0) - (b.answeredAt || 0);
      const pa = state.players[a.playerId] || {};
      const pb = state.players[b.playerId] || {};
      if ((pa.joinedAt || 0) !== (pb.joinedAt || 0)) return (pa.joinedAt || 0) - (pb.joinedAt || 0);
      return String(pa.name || '').localeCompare(String(pb.name || ''), 'ar');
    });
  const best = candidates[0];
  if (!best) return null;
  const player = state.players[best.playerId] || {};
  return {
    playerId: player.id,
    name: player.name || 'مشارك',
    team: player.team || '',
    points: Number(best.points || 0),
    speedBonus: Number(best.speedBonus || 0),
    responseTimeMs: Number(best.responseTimeMs || 0)
  };
}

function answerStats(questionId) {
  const q = state.questions.find(item => item.id === questionId) || currentQuestion();
  const bucket = state.answers[questionId] || {};
  const stats = {
    totalPlayers: Object.values(state.players).filter(p => !p.kicked).length,
    answered: 0,
    disqualified: 0,
    optionCounts: q ? q.options.map(() => 0) : [],
    topCorrect: null
  };
  for (const ans of Object.values(bucket)) {
    if (ans.disqualified) {
      stats.disqualified += 1;
      continue;
    }
    if (Number.isInteger(ans.optionIndex)) {
      stats.answered += 1;
      if (stats.optionCounts[ans.optionIndex] !== undefined) stats.optionCounts[ans.optionIndex] += 1;
    }
  }
  stats.topCorrect = questionTopCorrect(questionId);
  return stats;
}

function sanitizeQuestion(q, reveal, admin) {
  if (!q) return null;
  const out = {
    id: q.id,
    category: q.category || '',
    text: q.text,
    options: q.options || [],
    timeLimit: Number(q.timeLimit || 30),
    points: Number(q.points || 100),
    number: state.questions.findIndex(item => item.id === q.id) + 1,
    totalQuestions: state.questions.length
  };
  if (admin || reveal) {
    out.correctIndex = q.correctIndex;
    out.explanation = q.explanation || '';
  }
  return out;
}

function publicState(role = 'display', playerId = null) {
  const q = currentQuestion();
  const reveal = state.phase === 'reveal' || state.phase === 'finished';
  const admin = role === 'admin';
  const leaderList = leaderboard(state.settings.leaderboardSize || 10);
  const base = {
    serverTime: now(),
    version: stateVersion,
    phase: state.phase,
    settings: publicSettings(),
    currentIndex: state.currentIndex,
    activeQuestionId: state.activeQuestionId,
    startedAt: state.startedAt,
    endsAt: state.endsAt,
    localIps: cachedLocalIps(),
    joinPath: '/join.html',
    displayPath: '/display.html',
    adminPath: '/admin.html',
    playersCount: Object.values(state.players).filter(p => !p.kicked).length,
    leaderboard: leaderList,
    tieBreakRule: 'عند تساوي النقاط وعدد الإجابات الصحيحة، يفوز الأقل في مجموع زمن الإجابات الصحيحة، ثم الأسبق في الوصول للنتيجة النهائية.'
  };

  if (state.phase === 'question' || state.phase === 'reveal') {
    base.currentQuestion = sanitizeQuestion(q, reveal, admin);
    base.stats = q ? answerStats(q.id) : answerStats(state.activeQuestionId);
  } else if (q) {
    base.nextQuestionPreview = admin ? sanitizeQuestion(q, true, true) : {
      number: state.currentIndex + 1,
      totalQuestions: state.questions.length,
      category: q.category || '',
      timeLimit: Number(q.timeLimit || 30),
      points: Number(q.points || 100)
    };
  }

  if (role === 'player' && playerId) {
    const p = state.players[playerId] || null;
    const rankEntry = leaderList.find(item => item.id === playerId) || null;
    base.me = p ? {
      id: p.id,
      name: p.name,
      team: p.team || '',
      connected: !!p.connected,
      kicked: !!p.kicked,
      score: p.totalScore || 0,
      correct: p.correctCount || 0,
      dq: p.disqualifiedCount || 0,
      rank: rankEntry ? rankEntry.rank : null
    } : null;
    if (q) {
      base.myAnswer = (state.answers[q.id] || {})[playerId] || null;
    }
  }

  if (admin) {
    base.questions = state.questions;
    base.players = Object.values(state.players).sort((a, b) => (b.joinedAt || 0) - (a.joinedAt || 0));
    base.answers = state.answers;
    base.diagnostics = diagnostics();
    base.analytics = questionAnalytics();
    base.studentRoster = rosterArray();
    base.adminPinDefaultWarning = ADMIN_PIN === '1234';
  }

  return base;
}

function writeSse(clientId, client) {
  try {
    const data = publicState(client.role, client.playerId);
    client.res.write(`id: ${stateVersion}\n`);
    client.res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch (err) {
    sseClients.delete(clientId);
  }
}

function broadcastNow() {
  stateVersion += 1;
  saveStateSoon();
  for (const [clientId, client] of sseClients.entries()) writeSse(clientId, client);
}

function broadcast(options = {}) {
  if (options.defer) {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      broadcastNow();
    }, Number(options.delayMs || 60));
    return;
  }
  if (broadcastTimer) {
    clearTimeout(broadcastTimer);
    broadcastTimer = null;
  }
  broadcastNow();
}

function scheduleAutoReveal() {
  clearTimeout(activeTimer);
  activeTimer = null;
  if (state.phase !== 'question' || !state.endsAt) return;
  const delay = Math.max(0, state.endsAt - now() + 400);
  activeTimer = setTimeout(() => {
    if (state.phase === 'question' && state.endsAt && now() >= state.endsAt) {
      state.phase = 'reveal';
      state.history.push({ at: now(), action: 'autoReveal', questionId: state.activeQuestionId });
      broadcast();
    }
  }, delay);
}

function startCurrentQuestion() {
  const q = currentQuestion();
  if (!q) throw new Error('لا يوجد سؤال في هذا الموضع.');
  state.phase = 'question';
  state.activeQuestionId = q.id;
  state.startedAt = now();
  state.endsAt = state.startedAt + Number(q.timeLimit || 30) * 1000;
  ensureAnswerBucket(q.id);
  snapshotState('before-question-' + (state.currentIndex + 1));
  state.history.push({ at: now(), action: 'startQuestion', questionId: q.id, index: state.currentIndex });
  scheduleAutoReveal();
  broadcast();
}

function revealCurrentQuestion(manual = true) {
  if (!currentQuestion()) throw new Error('لا يوجد سؤال حالي.');
  clearTimeout(activeTimer);
  activeTimer = null;
  state.phase = 'reveal';
  snapshotState('after-question-' + (state.currentIndex + 1));
  state.history.push({ at: now(), action: manual ? 'manualReveal' : 'reveal', questionId: state.activeQuestionId });
  broadcast();
}

function moveQuestion(delta) {
  const next = state.currentIndex + delta;
  if (next < 0 || next >= state.questions.length) throw new Error('لا يوجد سؤال آخر.');
  clearTimeout(activeTimer);
  activeTimer = null;
  state.currentIndex = next;
  state.phase = 'lobby';
  state.activeQuestionId = null;
  state.startedAt = null;
  state.endsAt = null;
  state.history.push({ at: now(), action: delta > 0 ? 'nextQuestion' : 'previousQuestion', index: next });
  broadcast();
}

function finishQuiz() {
  clearTimeout(activeTimer);
  activeTimer = null;
  state.phase = 'finished';
  state.activeQuestionId = null;
  state.startedAt = null;
  state.endsAt = null;
  snapshotState('final');
  state.history.push({ at: now(), action: 'finishQuiz' });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const result = {
    exportedAt: new Date().toISOString(),
    settings: publicSettings(),
    leaderboard: leaderboard(9999),
    questions: state.questions,
    players: state.players,
    answers: state.answers
  };
  fs.writeFileSync(path.join(RESULTS_DIR, `results-${stamp}.json`), JSON.stringify(result, null, 2), 'utf8');
  fs.writeFileSync(path.join(RESULTS_DIR, `results-${stamp}.csv`), buildCsv(), 'utf8');
  broadcast();
}

function buildCsv() {
  recomputeScores();
  const rows = [];
  const header = ['rank', 'name', 'team', 'score', 'correct', 'disqualified'];
  for (const q of state.questions) header.push(`Q${state.questions.indexOf(q) + 1}`);
  rows.push(header);
  const list = leaderboard(9999);
  for (const entry of list) {
    const p = state.players[entry.id];
    const row = [entry.rank, p.name, p.team || '', entry.score, entry.correct, entry.dq];
    for (const q of state.questions) {
      const ans = (state.answers[q.id] || {})[p.id];
      if (!ans) row.push('');
      else if (ans.disqualified) row.push('DQ: ' + (ans.reason || 'cheat'));
      else row.push(ans.isCorrect ? 'correct' : 'wrong');
    }
    rows.push(row);
  }
  return rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
}

function joinPlayer(body) {
  let name = String(body.name || '').trim().slice(0, 60);
  let team = String(body.team || '').trim().slice(0, 60);
  const studentCode = String(body.studentCode || '').trim().slice(0, 40);
  if (state.settings.lockJoinAfterStart && state.phase !== 'lobby') throw new Error('تم قفل الدخول بعد بداية المسابقة. راجع المنظم.');
  const rosterEnabled = !!state.settings.enforceStudentRoster;
  const key = rosterKey(studentCode);
  let rosterEntry = null;
  if ((state.settings.requireStudentCode || rosterEnabled) && !studentCode) throw new Error('كود الطالب مطلوب للدخول.');
  if (rosterEnabled) {
    rosterEntry = (state.studentRoster || {})[key];
    if (!rosterEntry) throw new Error('هذا الكود غير موجود في قائمة الطلاب الرسمية. راجع المنظم.');
    if (rosterEntry.disabled) throw new Error('هذا الكود معطل من الإدارة.');
    const usedPlayer = rosterEntry.usedBy ? state.players[rosterEntry.usedBy] : null;
    if (usedPlayer && !usedPlayer.kicked) throw new Error('هذا الكود دخل بالفعل. اطلب من المنظم زر إعادة دخول الطالب.');
    if (!name && rosterEntry.name) name = rosterEntry.name;
    if (!team && rosterEntry.team) team = rosterEntry.team;
  }
  if (!name) throw new Error('اكتب اسم الطالب أو الفريق.');
  if (activePlayerCount() >= Number(state.settings.maxPlayers || 120)) throw new Error('وصل عدد المشاركين للحد الأقصى المحدد.');

  const existingPlayers = Object.values(state.players || {}).filter(p => !p.kicked);
  if (studentCode && !rosterEnabled) {
    const duplicateCode = existingPlayers.find(p => normalizeKey(p.studentCode) === normalizeKey(studentCode));
    if (duplicateCode) throw new Error('هذا الكود مسجل بالفعل. استخدم جهازك الأصلي أو راجع المنظم.');
  } else if (!studentCode) {
    const duplicateName = existingPlayers.find(p => normalizeKey(p.name) === normalizeKey(name) && normalizeKey(p.team) === normalizeKey(team));
    if (duplicateName) throw new Error('هذا الاسم مسجل بالفعل. أضف كود الطالب أو راجع المنظم.');
  }

  const playerId = id('p_');
  state.players[playerId] = {
    id: playerId,
    name,
    team,
    studentCode,
    joinedAt: now(),
    lastSeen: now(),
    connected: false,
    kicked: false,
    totalScore: 0,
    correctCount: 0,
    answeredCount: 0,
    disqualifiedCount: 0,
    totalCorrectResponseMs: 0,
    lastCorrectAt: null,
    latencyMs: null,
    violations: []
  };
  if (rosterEntry) {
    rosterEntry.usedBy = playerId;
    rosterEntry.joinedAt = new Date().toISOString();
  }
  state.history.push({ at: now(), action: 'join', playerId, name, team, studentCode });
  markScoresDirty();
  broadcast();
  return { playerId, state: publicState('player', playerId) };
}

function answerQuestion(body) {
  const playerId = String(body.playerId || '');
  const questionId = String(body.questionId || '');
  const optionIndex = Number(body.optionIndex);
  const p = state.players[playerId];
  const q = currentQuestion();
  if (!p || p.kicked) throw new Error('هذا الطالب غير مسجل أو تم استبعاده.');
  if (state.phase !== 'question') throw new Error('السؤال غير مفتوح الآن.');
  if (!q || q.id !== questionId || state.activeQuestionId !== questionId) throw new Error('هذا ليس السؤال الحالي.');
  if (now() > state.endsAt) throw new Error('انتهى وقت السؤال.');
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= q.options.length) throw new Error('اختيار غير صحيح.');
  const bucket = ensureAnswerBucket(q.id);
  const old = bucket[playerId];
  if (old && old.disqualified) throw new Error('تم استبعادك من هذا السؤال بسبب الخروج من الصفحة.');
  if (old && Number.isInteger(old.optionIndex)) throw new Error('تم تسجيل إجابتك مسبقا ولا يمكن تغييرها.');

  const answeredAt = now();
  const elapsed = Math.max(0, answeredAt - state.startedAt);
  const totalTime = Number(q.timeLimit || 30) * 1000;
  const isCorrect = optionIndex === Number(q.correctIndex);
  const speedBonus = isCorrect ? Math.round(Math.max(0, (totalTime - elapsed) / totalTime) * 50) : 0;
  const points = isCorrect ? Number(q.points || 100) : 0;
  bucket[playerId] = {
    playerId,
    questionId: q.id,
    optionIndex,
    answeredAt,
    responseTimeMs: elapsed,
    isCorrect,
    points,
    speedBonus,
    disqualified: false
  };
  p.lastSeen = answeredAt;
  state.history.push({ at: answeredAt, action: 'answer', playerId, questionId: q.id, optionIndex });
  markScoresDirty();
  broadcast({ defer: true, delayMs: 50 });
  return { ok: true, answer: bucket[playerId] };
}

function disqualifyPlayerFromQuestion(playerId, reason) {
  const p = state.players[playerId];
  const q = currentQuestion();
  if (!p || p.kicked || !q || state.phase !== 'question') return false;
  const bucket = ensureAnswerBucket(q.id);
  bucket[playerId] = {
    playerId,
    questionId: q.id,
    optionIndex: null,
    answeredAt: now(),
    responseTimeMs: Math.max(0, now() - (state.startedAt || now())),
    isCorrect: false,
    points: 0,
    speedBonus: 0,
    disqualified: true,
    reason: reason || 'left_page'
  };
  p.violations = p.violations || [];
  p.violations.push({ at: now(), questionId: q.id, reason: reason || 'left_page' });
  p.lastSeen = now();
  state.history.push({ at: now(), action: 'disqualifyQuestion', playerId, questionId: q.id, reason: reason || 'left_page' });
  markScoresDirty();
  return true;
}

function restorePlayerCurrentQuestion(playerId) {
  const p = state.players[playerId];
  const q = currentQuestion();
  if (!p || !q) return false;
  const bucket = ensureAnswerBucket(q.id);
  const ans = bucket[playerId];
  if (!ans || !ans.disqualified) return false;
  delete bucket[playerId];
  p.lastSeen = now();
  markScoresDirty();
  state.history.push({ at: now(), action: 'restoreQuestion', playerId, questionId: q.id });
  return true;
}

function handleCheat(body) {
  const playerId = String(body.playerId || '');
  const questionId = String(body.questionId || '');
  const reason = String(body.reason || 'left_page').slice(0, 80);
  const q = currentQuestion();
  if (!q || q.id !== questionId) return { ok: false, message: 'لا يوجد سؤال مطابق الآن.' };
  const done = disqualifyPlayerFromQuestion(playerId, reason);
  if (done) broadcast({ defer: true, delayMs: 50 });
  return { ok: done };
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 5_000_000) {
        reject(new Error('حجم الطلب كبير جدا.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch { reject(new Error('JSON غير صحيح.')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(text);
}

function validAdminToken(token) {
  return token && adminTokens.has(String(token));
}

function adminAction(body) {
  const token = body.token || body.adminToken;
  if (!validAdminToken(token)) throw new Error('رمز الإدارة غير صحيح.');
  const action = String(body.action || '');
  const payload = body.payload || {};

  if (action === 'setSettings') {
    if (payload.eventTitle !== undefined) state.settings.eventTitle = String(payload.eventTitle).slice(0, 120);
    if (payload.collegeName !== undefined) state.settings.collegeName = String(payload.collegeName).slice(0, 160);
    if (payload.strictDisconnect !== undefined) state.settings.strictDisconnect = !!payload.strictDisconnect;
    if (payload.leaderboardSize !== undefined) state.settings.leaderboardSize = Math.max(3, Math.min(50, Number(payload.leaderboardSize) || 10));
    if (payload.lockJoinAfterStart !== undefined) state.settings.lockJoinAfterStart = !!payload.lockJoinAfterStart;
    if (payload.requireStudentCode !== undefined) state.settings.requireStudentCode = !!payload.requireStudentCode;
    if (payload.enforceStudentRoster !== undefined) state.settings.enforceStudentRoster = !!payload.enforceStudentRoster;
    if (payload.maxPlayers !== undefined) state.settings.maxPlayers = Math.max(1, Math.min(1000, Number(payload.maxPlayers) || 120));
    if (payload.disconnectGraceMs !== undefined) state.settings.disconnectGraceMs = Math.max(1000, Math.min(60000, Number(payload.disconnectGraceMs) || 7000));
    if (payload.shareMessage !== undefined) state.settings.shareMessage = String(payload.shareMessage).slice(0, 1000);
    if (payload.collegeLogoDataUrl !== undefined) state.settings.collegeLogoUrl = saveLogoDataUrl(payload.collegeLogoDataUrl);
    delete state.settings.collegeImageData;
  } else if (action === 'setQuestions') {
    if (!Array.isArray(payload.questions)) throw new Error('قائمة الأسئلة غير صحيحة.');
    state.questions = payload.questions.map(normalizeQuestion);
    state.currentIndex = 0;
    state.phase = 'lobby';
    state.activeQuestionId = null;
    state.startedAt = null;
    state.endsAt = null;
    state.answers = {};
    markScoresDirty();
    clearTimeout(activeTimer);
  } else if (action === 'addQuestion') {
    state.questions.push(normalizeQuestion(payload.question || payload));
  } else if (action === 'updateQuestion') {
    const index = Number(payload.index);
    if (!Number.isInteger(index) || index < 0 || index >= state.questions.length) throw new Error('رقم السؤال غير صحيح.');
    const existingId = state.questions[index].id;
    state.questions[index] = Object.assign(normalizeQuestion(payload.question || {}), { id: existingId });
  } else if (action === 'deleteQuestion') {
    const index = Number(payload.index);
    if (!Number.isInteger(index) || index < 0 || index >= state.questions.length) throw new Error('رقم السؤال غير صحيح.');
    const removed = state.questions.splice(index, 1)[0];
    if (removed) delete state.answers[removed.id];
    state.currentIndex = Math.max(0, Math.min(state.currentIndex, state.questions.length - 1));
  } else if (action === 'startCurrent') {
    startCurrentQuestion();
    return { ok: true };
  } else if (action === 'reveal') {
    revealCurrentQuestion(true);
    return { ok: true };
  } else if (action === 'next') {
    moveQuestion(1);
    return { ok: true };
  } else if (action === 'previous') {
    moveQuestion(-1);
    return { ok: true };
  } else if (action === 'finish') {
    finishQuiz();
    return { ok: true };
  } else if (action === 'resetQuiz') {
    clearTimeout(activeTimer);
    state.phase = 'lobby';
    state.currentIndex = 0;
    state.activeQuestionId = null;
    state.startedAt = null;
    state.endsAt = null;
    state.answers = {};
    markScoresDirty();
    for (const p of Object.values(state.players)) {
      p.totalScore = 0;
      p.correctCount = 0;
      p.answeredCount = 0;
      p.disqualifiedCount = 0;
      p.totalCorrectResponseMs = 0;
      p.lastCorrectAt = null;
      p.violations = [];
    }
  } else if (action === 'resetPlayers') {
    state.players = {};
    state.answers = {};
    for (const item of Object.values(state.studentRoster || {})) { item.usedBy = ''; item.joinedAt = null; }
    markScoresDirty();
  } else if (action === 'kick') {
    const playerId = String(payload.playerId || '');
    if (state.players[playerId]) { state.players[playerId].kicked = true; markScoresDirty(); }
  } else if (action === 'restore') {
    const playerId = String(payload.playerId || '');
    if (state.players[playerId]) { state.players[playerId].kicked = false; markScoresDirty(); }
  } else if (action === 'dqCurrent') {
    const playerId = String(payload.playerId || '');
    disqualifyPlayerFromQuestion(playerId, 'admin_dq');
  } else if (action === 'undoDqCurrent') {
    const playerId = String(payload.playerId || '');
    restorePlayerCurrentQuestion(playerId);
  } else if (action === 'releaseStudentAccess') {
    const playerId = String(payload.playerId || '');
    const p = state.players[playerId];
    if (!p) throw new Error('الطالب غير موجود.');
    const key = rosterKey(p.studentCode || '');
    if (key && state.studentRoster && state.studentRoster[key]) {
      state.studentRoster[key].usedBy = '';
      state.studentRoster[key].joinedAt = null;
    }
    p.kicked = true;
    p.connected = false;
    p.releasedAt = new Date().toISOString();
    markScoresDirty();
  } else if (action === 'setStudentRoster') {
    const roster = parseStudentRosterText(payload.text || '');
    state.studentRoster = roster;
  } else if (action === 'clearStudentRoster') {
    state.studentRoster = {};
  } else if (action === 'forceBackup') {
    const file = snapshotState('manual');
    if (!file) throw new Error('لم يتم إنشاء نسخة احتياطية.');
  } else if (action === 'restartCurrent') {
    const q = currentQuestion();
    if (!q) throw new Error('لا يوجد سؤال حالي.');
    delete state.answers[q.id];
    state.phase = 'lobby';
    state.activeQuestionId = null;
    state.startedAt = null;
    state.endsAt = null;
    clearTimeout(activeTimer);
    markScoresDirty();
    startCurrentQuestion();
    return { ok: true };
  } else if (action === 'cancelCurrent') {
    const q = currentQuestion();
    if (q) delete state.answers[q.id];
    state.phase = 'lobby';
    state.activeQuestionId = null;
    state.startedAt = null;
    state.endsAt = null;
    clearTimeout(activeTimer);
    markScoresDirty();
  } else if (action === 'addTime') {
    const seconds = Math.max(1, Math.min(300, Number(payload.seconds || 10)));
    if (state.phase !== 'question' || !state.endsAt) throw new Error('لا يوجد سؤال مفتوح لإضافة الوقت.');
    state.endsAt += seconds * 1000;
    scheduleAutoReveal();
  } else if (action === 'importQuestionsCsv') {
    const questions = parseQuestionsCsv(payload.text || '');
    state.questions = questions;
    state.currentIndex = 0;
    state.phase = 'lobby';
    state.activeQuestionId = null;
    state.startedAt = null;
    state.endsAt = null;
    state.answers = {};
    markScoresDirty();
    clearTimeout(activeTimer);
  } else {
    throw new Error('أمر إدارة غير معروف.');
  }

  state.history.push({ at: now(), action: 'admin:' + action });
  broadcast();
  return { ok: true };
}

function normalizeQuestion(input) {
  const text = String(input.text || '').trim();
  const options = Array.isArray(input.options) ? input.options.map(x => String(x).trim()).filter(Boolean).slice(0, 6) : [];
  const correctIndex = Number(input.correctIndex);
  if (!text) throw new Error('نص السؤال مطلوب.');
  if (options.length < 2) throw new Error('لازم يكون عند السؤال اختياران على الأقل.');
  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) throw new Error('رقم الإجابة الصحيحة غير صحيح.');
  return {
    id: input.id || id('q_'),
    category: String(input.category || 'General').trim().slice(0, 60),
    text: text.slice(0, 500),
    options,
    correctIndex,
    timeLimit: Math.max(5, Math.min(300, Number(input.timeLimit || 30))),
    points: Math.max(1, Math.min(10000, Number(input.points || 100))),
    explanation: String(input.explanation || '').trim().slice(0, 800)
  };
}


function qrSvg(text) {
  const version = 4;
  const size = 33;
  const dataCodewords = 80;
  const eccCodewords = 20;
  const mask = 0;
  const bytes = Buffer.from(String(text || ''), 'utf8');
  if (bytes.length > 78) throw new Error('الرابط طويل جدا لرمز QR المحلي.');

  const bits = [];
  const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const capacityBits = dataCodewords * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0; data.length < dataCodewords; pad ^= 1) data.push(pad ? 0x11 : 0xec);
  const codewords = data.concat(rsEcc(data, eccCodewords));

  const modules = Array.from({ length: size }, () => Array(size).fill(false));
  const func = Array.from({ length: size }, () => Array(size).fill(false));
  const set = (x, y, dark, isFunc = true) => { if (x >= 0 && y >= 0 && x < size && y < size) { modules[y][x] = !!dark; if (isFunc) func[y][x] = true; } };
  function finder(x, y) {
    for (let dy = -1; dy <= 7; dy++) for (let dx = -1; dx <= 7; dx++) {
      const xx = x + dx, yy = y + dy;
      const dark = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6 && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
      set(xx, yy, dark, true);
    }
  }
  finder(0, 0); finder(size - 7, 0); finder(0, size - 7);
  for (let i = 8; i < size - 8; i++) { set(i, 6, i % 2 === 0, true); set(6, i, i % 2 === 0, true); }
  function alignment(cx, cy) {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 1, true);
    }
  }
  alignment(26, 26);
  set(8, 4 * version + 9, true, true);
  // Reserve format areas
  for (let i = 0; i < 9; i++) { if (i !== 6) { func[8][i] = true; func[i][8] = true; } }
  for (let i = 0; i < 8; i++) { func[8][size - 1 - i] = true; func[size - 1 - i][8] = true; }

  const dataBits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) dataBits.push((cw >>> i) & 1);
  let bitIndex = 0;
  let upward = true;
  for (let x = size - 1; x >= 1; x -= 2) {
    if (x === 6) x--;
    for (let j = 0; j < size; j++) {
      const y = upward ? size - 1 - j : j;
      for (let dx = 0; dx < 2; dx++) {
        const xx = x - dx;
        if (func[y][xx]) continue;
        let dark = bitIndex < dataBits.length ? dataBits[bitIndex++] === 1 : false;
        if (((xx + y) & 1) === 0) dark = !dark;
        modules[y][xx] = dark;
      }
    }
    upward = !upward;
  }

  drawFormat(modules, 1, mask); // ECL L = 1
  const scale = 8, quiet = 4;
  let rects = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (modules[y][x]) rects += `<rect x="${(x + quiet) * scale}" y="${(y + quiet) * scale}" width="${scale}" height="${scale}"/>`;
  const dim = (size + quiet * 2) * scale;
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

function drawFormat(modules, eclBits, mask) {
  const size = modules.length;
  let data = (eclBits << 3) | mask;
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) if (((rem >>> i) & 1) !== 0) rem ^= gen << (i - 10);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = i => ((bits >>> i) & 1) !== 0;
  const coords1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
  const coords2 = [[size-1,8],[size-2,8],[size-3,8],[size-4,8],[size-5,8],[size-6,8],[size-7,8],[8,size-8],[8,size-7],[8,size-6],[8,size-5],[8,size-4],[8,size-3],[8,size-2],[8,size-1]];
  for (let i = 0; i < 15; i++) { const [x1,y1] = coords1[i]; modules[y1][x1] = bit(i); const [x2,y2] = coords2[i]; modules[y2][x2] = bit(i); }
}

function rsEcc(data, degree) {
  const exp = new Array(512);
  const log = new Array(256).fill(0);
  let x = 1;
  for (let i = 0; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const mul = (a, b) => a && b ? exp[log[a] + log[b]] : 0;

  const divisor = new Array(degree).fill(0);
  divisor[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      divisor[j] = mul(divisor[j], root);
      if (j + 1 < degree) divisor[j] ^= divisor[j + 1];
    }
    root = mul(root, 2);
  }

  const result = new Array(degree).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift();
    result.push(0);
    for (let i = 0; i < degree; i++) result[i] ^= mul(divisor[i], factor);
  }
  return result;
}


function handleSse(req, res, query) {
  if (req.socket) {
    req.socket.setNoDelay(true);
    req.socket.setKeepAlive(true, 1000);
  }
  const role = String(query.role || 'display');
  const playerId = String(query.playerId || '');
  const token = String(query.token || '');

  if (role === 'admin' && !validAdminToken(token)) {
    sendJson(res, 403, { error: 'رمز الإدارة غير صحيح.' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (res.flushHeaders) res.flushHeaders();
  res.write('retry: 500\n\n');
  const clientId = id('sse_');
  sseClients.set(clientId, { res, role, playerId, token });

  if (role === 'player' && state.players[playerId]) {
    state.players[playerId].connected = true;
    state.players[playerId].lastSeen = now();
    saveState();
  }

  writeSse(clientId, { res, role, playerId, token });

  const heartbeat = setInterval(() => {
    try { res.write(`: ping ${Date.now()}\n\n`); }
    catch {
      clearInterval(heartbeat);
      sseClients.delete(clientId);
    }
  }, 10000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(clientId);
    if (role === 'player' && state.players[playerId]) {
      state.players[playerId].connected = false;
      state.players[playerId].lastSeen = now();
      const closedAt = now();
      const questionIdAtClose = state.activeQuestionId;
      const grace = Math.max(1000, Number(state.settings.disconnectGraceMs || 7000));
      if (state.settings.strictDisconnect && state.phase === 'question') {
        setTimeout(() => {
          const p = state.players[playerId];
          if (!p || p.kicked) return;
          const hasActiveSse = countPlayerSse(playerId) > 0;
          const lastSeenAfterClose = Number(p.lastSeen || 0) > closedAt;
          const sameQuestion = state.phase === 'question' && state.activeQuestionId === questionIdAtClose;
          const alreadyAnswered = !!((state.answers[questionIdAtClose] || {})[playerId]);
          if (sameQuestion && !hasActiveSse && !lastSeenAfterClose && !alreadyAnswered) {
            if (disqualifyPlayerFromQuestion(playerId, 'connection_lost')) broadcast({ defer: true, delayMs: 50 });
          }
        }, grace);
      }
      broadcast();
    }
  });
}

function serveStatic(req, res, pathname) {
  let filePath = pathname;
  if (filePath === '/') filePath = '/join.html';
  if (filePath === '/admin') filePath = '/admin.html';
  if (filePath === '/display') filePath = '/display.html';
  if (filePath === '/join') filePath = '/join.html';
  if (filePath === '/join.htm' || filePath === '/join.htn') filePath = '/join.html';
  if (filePath === '/admin.htm' || filePath === '/admin.htn') filePath = '/admin.html';
  if (filePath === '/display.htm' || filePath === '/display.htn') filePath = '/display.html';
  filePath = path.normalize(filePath).replace(/^([.][.][/\\])+/, '');
  const absolute = path.join(PUBLIC_DIR, filePath);
  if (!absolute.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, 'Forbidden');
    return;
  }
  fs.readFile(absolute, (err, data) => {
    if (err) {
      sendText(res, 404, 'Not found');
      return;
    }
    const ext = path.extname(absolute).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // Phones often keep an old JS file in cache. Never cache local quiz assets.
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsed.pathname;
  const query = Object.fromEntries(parsed.searchParams.entries());

  try {
    if (pathname === '/events') {
      handleSse(req, res, query);
      return;
    }

    if (pathname === '/api/qr.svg' && req.method === 'GET') {
      const text = String(query.text || '');
      sendText(res, 200, qrSvg(text), 'image/svg+xml; charset=utf-8');
      return;
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      sendJson(res, 200, publicState(String(query.role || 'display'), String(query.playerId || '')));
      return;
    }

    if (pathname === '/api/join' && req.method === 'POST') {
      checkRateLimit(req, 'join', 240, 60000);
      const body = await parseJsonBody(req);
      sendJson(res, 200, joinPlayer(body));
      return;
    }

    if (pathname === '/api/player/answer' && req.method === 'POST') {
      checkRateLimit(req, 'answer', 300, 10000);
      const body = await parseJsonBody(req);
      sendJson(res, 200, answerQuestion(body));
      return;
    }

    if (pathname === '/api/player/cheat' && req.method === 'POST') {
      checkRateLimit(req, 'cheat', 120, 30000);
      const body = await parseJsonBody(req);
      sendJson(res, 200, handleCheat(body));
      return;
    }

    if (pathname === '/api/player/ping' && req.method === 'POST') {
      checkRateLimit(req, 'ping', 240, 60000);
      const body = await parseJsonBody(req);
      const playerId = String(body.playerId || '');
      if (state.players[playerId]) {
        const t = now();
        state.players[playerId].lastSeen = t;
        state.players[playerId].connected = true;
        if (body.clientTime) state.players[playerId].latencyMs = Math.max(0, Math.min(60000, t - Number(body.clientTime)));
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/admin/login' && req.method === 'POST') {
      checkRateLimit(req, 'adminLogin', 20, 60000);
      const body = await parseJsonBody(req);
      if (String(body.pin || '') !== ADMIN_PIN) {
        sendJson(res, 403, { error: 'PIN الإدارة غير صحيح.' });
        return;
      }
      const token = id('adm_');
      adminTokens.add(token);
      sendJson(res, 200, { token, state: publicState('admin') });
      return;
    }

    if (pathname === '/api/admin/state' && req.method === 'GET') {
      const token = String(query.token || '');
      if (!validAdminToken(token)) {
        sendJson(res, 403, { error: 'رمز الإدارة غير صحيح.' });
        return;
      }
      sendJson(res, 200, publicState('admin'));
      return;
    }

    if (pathname === '/api/admin/action' && req.method === 'POST') {
      checkRateLimit(req, 'adminAction', 120, 60000);
      const body = await parseJsonBody(req);
      sendJson(res, 200, adminAction(body));
      return;
    }

    if (pathname === '/api/admin/export.csv' && req.method === 'GET') {
      const token = String(query.token || '');
      if (!validAdminToken(token)) {
        sendText(res, 403, 'Forbidden');
        return;
      }
      const csv = buildCsv();
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="quiz-results.csv"'
      });
      res.end(csv);
      return;
    }

    if (pathname === '/api/admin/export.json' && req.method === 'GET') {
      const token = String(query.token || '');
      if (!validAdminToken(token)) {
        sendText(res, 403, 'Forbidden');
        return;
      }
      const payload = {
        exportedAt: new Date().toISOString(),
        settings: publicSettings(),
        leaderboard: leaderboard(9999),
        questions: state.questions,
        players: state.players,
        answers: state.answers
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="quiz-results.json"'
      });
      res.end(JSON.stringify(payload, null, 2));
      return;
    }


    if (pathname === '/api/admin/report.html' && req.method === 'GET') {
      const token = String(query.token || '');
      if (!validAdminToken(token)) {
        sendText(res, 403, 'Forbidden');
        return;
      }
      sendText(res, 200, buildReportHtml(), 'text/html; charset=utf-8');
      return;
    }

    if (pathname === '/api/admin/students-template.csv' && req.method === 'GET') {
      const token = String(query.token || '');
      if (!validAdminToken(token)) { sendText(res, 403, 'Forbidden'); return; }
      const csv = 'code,name,team\n001,Student 1,Team A\n002,Student 2,Team A\n003,Student 3,Team B\n';
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="students-template.csv"' });
      res.end(csv);
      return;
    }

    if (pathname === '/api/admin/questions-template.csv' && req.method === 'GET') {
      const token = String(query.token || '');
      if (!validAdminToken(token)) { sendText(res, 403, 'Forbidden'); return; }
      const csv = 'category,question,A,B,C,D,correct,timeLimit,points,explanation\nCyber Security,What does HTTPS protect?,Speed,Confidentiality,Screen brightness,Storage,B,30,100,HTTPS encrypts traffic between browser and server.\n';
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="questions-template.csv"' });
      res.end(csv);
      return;
    }

    serveStatic(req, res, pathname);
  } catch (err) {
    sendJson(res, 400, { error: err.message || 'حدث خطأ غير متوقع.' });
  }
});

setInterval(() => {
  for (const [clientId, client] of sseClients.entries()) {
    try { client.res.write(': ping\n\n'); }
    catch { sseClients.delete(clientId); }
  }
}, 15000);

if (state.phase === 'question' && state.endsAt && state.endsAt > now()) {
  scheduleAutoReveal();
} else if (state.phase === 'question') {
  state.phase = 'reveal';
  saveState();
}

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalIps();
  console.log('==================================================');
  console.log('Tech Quiz Local Server is running');
  console.log(`Admin PIN: ${ADMIN_PIN}`);
  console.log(`Local:   http://localhost:${PORT}/admin.html`);
  for (const ip of ips) {
    console.log(`Network: http://${ip}:${PORT}/join.html`);
  }
  console.log('Display: /display.html');
  console.log('==================================================');
});
