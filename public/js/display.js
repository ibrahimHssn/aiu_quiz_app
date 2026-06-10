'use strict';

const $ = (id) => document.getElementById(id);
let state = null;
let serverOffset = 0;
let tickTimer = null;
let fallbackPollTimer = null;
let lastRenderedVersion = -1;
let lastSseMessageAt = 0;
let lastRenderKey = '';
const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>\"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}
function phaseArabic(phase) {
  return { lobby: 'انتظار الطلاب', question: 'السؤال مفتوح', reveal: 'إظهار النتيجة', finished: 'النتائج النهائية' }[phase] || phase;
}
function serverNow() { return Date.now() + serverOffset; }
function makeDisplayRenderKey(state) {
  const qid = state.currentQuestion ? state.currentQuestion.id : (state.activeQuestionId || 'no-question');
  return [state.phase, state.currentIndex, qid].join('|');
}
function collegeBrandHTML() {
  if (state && state.settings && state.settings.collegeLogoUrl) {
    return `<img class="college-logo" src="${state.settings.collegeLogoUrl}" alt="college logo"><span>${escapeHtml(state.settings.collegeName || '')}</span>`;
  }
  return `<span class="logo-dot"></span><span>${escapeHtml((state && state.settings && state.settings.collegeName) || 'كلية تكنولوجيا الحاسوب والمعلومات')}</span>`;
}

function render(newState) {
  state = newState;
  serverOffset = (state.serverTime || Date.now()) - Date.now();
  $('displayTitle').textContent = state.settings.eventTitle || 'مسابقة اليوم العلمي';
  $('displayCollege').textContent = state.settings.collegeName || 'كلية تكنولوجيا الحاسوب والمعلومات';
  $('displayBrand').innerHTML = collegeBrandHTML();
  $('phaseText').textContent = phaseArabic(state.phase);

  const renderKey = makeDisplayRenderKey(state);
  if (state.phase === 'question' && renderKey === lastRenderKey) {
    updateQuestionLiveStats();
    updateTimer();
    return;
  }
  lastRenderKey = renderKey;

  renderLeaderboard();
  if (state.phase === 'question' && state.currentQuestion) renderQuestion();
  else if (state.phase === 'reveal' && state.currentQuestion) renderReveal();
  else if (state.phase === 'finished') renderFinished();
  else renderLobby();
}

function renderLeaderboard() {
  const html = (state.leaderboard || []).map(r => `
    <div class="rank-row ${r.rank === 1 ? 'rank-first' : r.rank === 2 ? 'rank-second' : r.rank === 3 ? 'rank-third' : ''}">
      <span class="rank-num">${r.rank === 1 ? '👑' : '#' + r.rank}</span>
      <span>${escapeHtml(r.name)}<br><small>${escapeHtml(r.team || '')}</small></span>
      <span class="score">${r.score}</span>
    </div>`).join('');
  $('leaderboard').innerHTML = html || '<p class="muted">لا توجد نتائج بعد.</p>';
}

function networkUrls() {
  const port = location.port || '3000';
  const links = (state.localIps || []).map(ip => `http://${ip}:${port}/join.html`);
  return links.length ? links : [`${location.origin}/join.html`];
}

function topLeaderCard(extra = '') {
  const lead = (state.leaderboard || [])[0];
  if (!lead) return '';
  return `
    <div class="spotlight animate-fade-up">
      <div class="spotlight-badge">⭐ المتصدر الآن</div>
      <div class="spotlight-name">${escapeHtml(lead.name)}</div>
      <div class="spotlight-sub">${escapeHtml(lead.team || 'بدون فريق')} - ${lead.score} نقطة</div>
      ${extra ? `<div class="spotlight-extra">${extra}</div>` : ''}
    </div>`;
}

function fireworkLayer() {
  return `<div class="fireworks-layer"><span>🎆</span><span>✨</span><span>🎉</span><span>🏆</span><span>✨</span><span>🎊</span><span>🎆</span></div>`;
}

function renderLobby() {
  clearInterval(tickTimer);
  const urls = networkUrls().map(u => `<div class="copy-box" style="margin:8px 0"><input readonly value="${escapeHtml(u)}" class="ltr"></div>`).join('');
  $('mainDisplay').innerHTML = `
    <div class="center animate-fade-up">
      <div class="waiting-icon floaty">💻</div>
      <h1 class="shine-text">استعدوا للمسابقة</h1>
      <p class="muted" style="font-size:24px">ادخلوا من الهاتف على الرابط التالي</p>
      <div style="max-width:760px;margin:20px auto">${urls}</div>
      <div class="notice ok" style="max-width:1000px;margin:18px auto">${escapeHtml(state.tieBreakRule || '')}</div>
      <div class="stats" style="max-width:900px;margin:20px auto">
        <div class="stat"><b>${state.playersCount || 0}</b><span>مشارك جاهز</span></div>
        <div class="stat"><b>${state.nextQuestionPreview ? state.nextQuestionPreview.number : 0}/${state.nextQuestionPreview ? state.nextQuestionPreview.totalQuestions : 0}</b><span>السؤال القادم</span></div>
        <div class="stat"><b>${state.nextQuestionPreview ? state.nextQuestionPreview.timeLimit : '-'}</b><span>ثانية</span></div>
        <div class="stat"><b>${state.nextQuestionPreview ? escapeHtml(state.nextQuestionPreview.category) : '-'}</b><span>المجال</span></div>
      </div>
      ${topLeaderCard()}
    </div>`;
}

function renderQuestion() {
  const q = state.currentQuestion;
  const opts = q.options.map((opt, i) => `<div class="option"><span class="letter">${letters[i]}</span><span>${escapeHtml(opt)}</span></div>`).join('');
  $('mainDisplay').innerHTML = `
    <div class="question-box instant-live">
      <div class="category">${escapeHtml(q.category)} - سؤال ${q.number}/${q.totalQuestions}</div>
      <div class="big-timer" id="displayTimer">0</div>
      <div class="timer-wrap"><div id="displayTimerBar" class="timer-bar"></div></div>
      <div class="question-title">${escapeHtml(q.text)}</div>
      <div class="options">${opts}</div>
      <div style="height:18px"></div>
      <div class="stats">
        <div class="stat"><b id="answeredCount">${state.stats ? state.stats.answered : 0}</b><span>أجابوا</span></div>
        <div class="stat"><b id="playersCountLive">${state.playersCount || 0}</b><span>مشارك</span></div>
        <div class="stat"><b id="dqCountLive">${state.stats ? state.stats.disqualified : 0}</b><span>استبعاد من السؤال</span></div>
        <div class="stat"><b>${q.points}</b><span>نقطة السؤال</span></div>
      </div>
      <div class="notice warn" style="margin-top:14px">من يخرج من صفحة المسابقة أثناء السؤال يُستبعد من هذا السؤال.</div>
    </div>`;
  updateTimer();
  clearInterval(tickTimer);
  tickTimer = setInterval(updateTimer, 200);
}

function updateQuestionLiveStats() {
  const answered = $('answeredCount');
  const players = $('playersCountLive');
  const dq = $('dqCountLive');
  if (answered) answered.textContent = String(state.stats ? state.stats.answered : 0);
  if (players) players.textContent = String(state.playersCount || 0);
  if (dq) dq.textContent = String(state.stats ? state.stats.disqualified : 0);
}

function updateTimer() {
  if (!state || state.phase !== 'question' || !state.currentQuestion) return;
  const q = state.currentQuestion;
  const remaining = Math.max(0, (state.endsAt || 0) - serverNow());
  const total = (q.timeLimit || 30) * 1000;
  const seconds = Math.ceil(remaining / 1000);
  const width = Math.max(0, Math.min(100, remaining / total * 100));
  const timer = $('displayTimer');
  const bar = $('displayTimerBar');
  if (timer) timer.textContent = String(seconds);
  if (bar) bar.style.width = width + '%';
}

function renderReveal() {
  clearInterval(tickTimer);
  const q = state.currentQuestion;
  const counts = state.stats ? state.stats.optionCounts : [];
  const max = Math.max(1, ...counts);
  const topCorrect = state.stats && state.stats.topCorrect;
  const winnerBox = topCorrect ? `
    <div class="winner-banner animate-fade-up">
      ${fireworkLayer()}
      <div class="winner-label">🏆 فائز هذا السؤال</div>
      <div class="winner-name">${escapeHtml(topCorrect.name)}</div>
      <div class="winner-sub">${escapeHtml(topCorrect.team || 'بدون فريق')} - ${(topCorrect.responseTimeMs / 1000).toFixed(2)} ثانية - ${q.points} نقطة</div>
      <div class="winner-msg">مبروك! لقد حقق أسرع إجابة صحيحة في هذا السؤال.</div>
    </div>` : `<div class="notice warn">لا يوجد فائز لهذا السؤال لأن أحدًا لم يجب إجابة صحيحة.</div>`;
  const opts = q.options.map((opt, i) => {
    const cls = i === q.correctIndex ? 'correct reveal-zoom' : '';
    const count = counts[i] || 0;
    const pct = Math.round((count / max) * 100);
    return `<div class="option ${cls}"><span class="letter">${letters[i]}</span><span style="flex:1">${escapeHtml(opt)}<br><small>${count} إجابة</small><div class="timer-wrap" style="margin-top:6px"><div class="timer-bar" style="width:${pct}%"></div></div></span></div>`;
  }).join('');
  $('mainDisplay').innerHTML = `
    <div class="question-box animate-fade-up">
      <div class="category">نتيجة السؤال ${q.number}/${q.totalQuestions}</div>
      ${winnerBox}
      <div class="question-title">${escapeHtml(q.text)}</div>
      <div class="options">${opts}</div>
      ${q.explanation ? `<p class="notice ok" style="font-size:20px">✅ ${escapeHtml(q.explanation)}</p>` : ''}
      <div class="stats">
        <div class="stat"><b>${state.stats ? state.stats.answered : 0}</b><span>أجابوا</span></div>
        <div class="stat"><b>${state.stats ? state.stats.disqualified : 0}</b><span>استبعاد</span></div>
        <div class="stat"><b>${state.playersCount || 0}</b><span>مشارك</span></div>
        <div class="stat"><b>${q.points}</b><span>نقاط السؤال</span></div>
      </div>
    </div>`;
}

function podiumCard(rank, entry, medal) {
  if (!entry) return '';
  return `
    <div class="podium-card podium-${rank} animate-fade-up" style="animation-delay:${rank * 0.12}s">
      <div class="podium-medal">${medal}</div>
      <div class="podium-rank">المركز ${rank}</div>
      <div class="podium-name">${escapeHtml(entry.name)}</div>
      <div class="podium-team">${escapeHtml(entry.team || 'بدون فريق')}</div>
      <div class="podium-score">${entry.score} نقطة</div>
      <div class="podium-msg">${rank === 1 ? 'مبروك المركز الأول 🎉' : rank === 2 ? 'مبروك المركز الثاني ✨' : 'مبروك المركز الثالث 🌟'}</div>
    </div>`;
}

function renderFinished() {
  clearInterval(tickTimer);
  const [first, second, third] = state.leaderboard || [];
  const winnersList = (state.leaderboard || []).slice(0, 10).map(r => `
    <div class="rank-row ${r.rank === 1 ? 'rank-first' : r.rank === 2 ? 'rank-second' : r.rank === 3 ? 'rank-third' : ''}">
      <span class="rank-num">#${r.rank}</span>
      <span>${escapeHtml(r.name)}<br><small>${escapeHtml(r.team || '')}</small></span>
      <span class="score">${r.score}</span>
    </div>`).join('');
  $('mainDisplay').innerHTML = `
    <div class="center animate-fade-up">
      <div class="confetti pop-celebrate">🏆</div>
      <h1 class="shine-text">انتهت المسابقة</h1>
      <p class="muted" style="font-size:24px">مبروك للفائزين وشكرا لكل المشاركين</p>
      <div class="notice ok" style="max-width:1000px;margin:16px auto">${escapeHtml(state.tieBreakRule || '')}</div>
      <div class="podium-wrap">
        ${podiumCard(2, second, '🥈')}
        ${podiumCard(1, first, '🥇')}
        ${podiumCard(3, third, '🥉')}
      </div>
      <div class="leaderboard" style="max-width:880px;margin:25px auto">${winnersList || '<p class="muted">لا توجد نتائج.</p>'}</div>
    </div>`;
}

function startFallbackPolling() {
  if (fallbackPollTimer) clearInterval(fallbackPollTimer);
  fallbackPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/state?role=display&t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const s = await res.json();
      if (!currentState || s.version !== lastRenderedVersion || s.phase !== currentState.phase || s.activeQuestionId !== currentState.activeQuestionId) {
        render(s);
      }
    } catch {}
  }, 500);
}

function connect() {
  const es = new EventSource('/events?role=display');
  es.onmessage = (ev) => {
    lastSseMessageAt = Date.now();
    render(JSON.parse(ev.data));
  };
  es.onerror = () => { $('phaseText').textContent = 'إعادة الاتصال...'; };
  startFallbackPolling();
}
connect();
