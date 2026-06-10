'use strict';

const VERSION = 'ready-100-v5';

const missingElement = {
  value: '',
  textContent: '',
  innerHTML: '',
  disabled: false,
  style: {},
  dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  addEventListener() {},
  removeEventListener() {},
  setAttribute() {},
  getAttribute() { return null; },
  focus() {},
  scrollIntoView() {}
};

const $ = (id) => document.getElementById(id) || missingElement;
const exists = (id) => !!document.getElementById(id);

let playerId = localStorage.getItem('techQuizPlayerId') || '';
let playerName = localStorage.getItem('techQuizPlayerName') || '';
let playerTeam = localStorage.getItem('techQuizPlayerTeam') || '';
let studentCode = localStorage.getItem('techQuizStudentCode') || '';
let currentState = null;
let serverOffset = 0;
let es = null;
let tickTimer = null;
let pingTimer = null;
let fallbackPollTimer = null;
let lastRenderKey = '';
let lastRenderedVersion = -1;
let selectedOption = null;
let answeringNow = false;
let cheatSentForQuestion = new Set();
let hiddenSince = 0;

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>\"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function cleanText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return String(value.text ?? value.label ?? value.value ?? value.name ?? fallback);
  return String(value);
}

function phaseArabic(phase) {
  return { lobby: 'انتظار', question: 'السؤال مفتوح', reveal: 'عرض النتيجة', finished: 'انتهت المسابقة' }[phase] || phase || '';
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setHtml(id, value) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = value;
}

function showSmallError(message) {
  const msg = escapeHtml(message || 'حدث خطأ غير متوقع.');
  const box = document.getElementById('playerContent') || document.getElementById('joinFormBox');
  if (box) {
    const old = document.getElementById('mobileErrorBox');
    if (old) old.remove();
    const div = document.createElement('div');
    div.id = 'mobileErrorBox';
    div.className = 'notice bad';
    div.style.marginTop = '10px';
    div.innerHTML = `⚠️ ${msg}`;
    box.prepend(div);
  } else {
    console.error(message);
  }
}

async function api(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Client-Version': VERSION },
    body: JSON.stringify(body || {}),
    cache: 'no-store'
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload.error || 'حدث خطأ في الاتصال بالسيرفر.');
  return payload;
}

function answerRenderKey(ans) {
  if (!ans) return 'no-answer';
  return [ans.optionIndex ?? '', ans.disqualified ? 'dq' : 'ok', ans.points ?? 0, ans.reason || ''].join(':');
}

function makeRenderKey(state) {
  const qid = state.currentQuestion ? state.currentQuestion.id : (state.activeQuestionId || 'no-question');
  const me = state.me || {};
  if (state.phase === 'question') {
    return [state.phase, state.currentIndex, qid, answerRenderKey(state.myAnswer), me.kicked ? 'kicked' : ''].join('|');
  }
  return [state.phase, state.currentIndex, qid, answerRenderKey(state.myAnswer), me.kicked ? 'kicked' : '', me.score || 0, me.correct || 0, me.rank || ''].join('|');
}

function applyCollegeBrand(settings = {}) {
  const title = cleanText(settings.eventTitle, 'مسابقة اليوم العلمي');
  const college = cleanText(settings.collegeName, 'كلية تكنولوجيا الحاسوب والمعلومات');
  setText('eventTitle', title);
  const brand = document.getElementById('joinBrand');
  if (brand) {
    if (settings.collegeLogoUrl) {
      brand.innerHTML = `<img class="college-logo" src="${settings.collegeLogoUrl}" alt="college logo"><span id="collegeName">${escapeHtml(college)}</span>`;
    } else {
      brand.innerHTML = `<span class="logo-dot"></span><span id="collegeName">${escapeHtml(college)}</span>`;
    }
  }
  setText('collegeName', college);
}

function connect() {
  if (!playerId) return;
  if (es) es.close();
  try {
    es = new EventSource(`/events?role=player&playerId=${encodeURIComponent(playerId)}&v=${Date.now()}`);
    es.onopen = () => {};
    es.onmessage = (ev) => {
      try {
        const next = JSON.parse(ev.data);
        render(next);
      } catch (err) {
        console.error('SSE render error:', err);
      }
    };
    es.onerror = () => {
      // Polling below is the reliable mobile fallback, so do not interrupt the student with alerts.
    };
  } catch (err) {
    console.error('EventSource failed:', err);
  }

  if (pingTimer) clearInterval(pingTimer);
  pingTimer = setInterval(() => api('/api/player/ping', { playerId, clientTime: Date.now() }).catch(() => {}), 10000);
  startFallbackPolling();
}

function startFallbackPolling() {
  if (fallbackPollTimer) clearInterval(fallbackPollTimer);
  const poll = async () => {
    if (!playerId) return;
    try {
      const res = await fetch(`/api/state?role=player&playerId=${encodeURIComponent(playerId)}&v=${VERSION}&t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const s = await res.json();
      const changed = !currentState ||
        s.version !== lastRenderedVersion ||
        s.phase !== currentState.phase ||
        s.activeQuestionId !== currentState.activeQuestionId ||
        (s.myAnswer && !currentState.myAnswer);
      if (changed) render(s);
    } catch (err) {
      console.error('poll failed:', err);
    }
  };
  poll();
  fallbackPollTimer = setInterval(poll, 1500);
}

async function join() {
  const name = $('studentName').value.trim();
  const team = $('studentTeam').value.trim();
  const code = $('studentCode').value.trim();
  const btn = document.getElementById('joinBtn');
  try {
    if (btn) btn.disabled = true;
    const res = await api('/api/join', { name, team, studentCode: code });
    playerId = res.playerId;
    playerName = name;
    playerTeam = team;
    studentCode = code;
    localStorage.setItem('techQuizPlayerId', playerId);
    localStorage.setItem('techQuizPlayerName', playerName);
    localStorage.setItem('techQuizPlayerTeam', playerTeam);
    localStorage.setItem('techQuizStudentCode', studentCode);
    lastRenderKey = '';
    showApp();
    if (res.state) render(res.state);
    connect();
  } catch (err) {
    showSmallError(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function showApp() {
  const form = document.getElementById('joinFormBox');
  const app = document.getElementById('playerApp');
  if (form) form.classList.add('hidden');
  if (app) app.classList.remove('hidden');
  setText('welcomeBox', `أهلا ${playerName || 'بك'}، أنت الآن داخل المسابقة.`);
}

function showJoinForm() {
  const form = document.getElementById('joinFormBox');
  const app = document.getElementById('playerApp');
  if (form) form.classList.remove('hidden');
  if (app) app.classList.add('hidden');
}

function serverNow() { return Date.now() + serverOffset; }

function render(state) {
  try {
    if (!state) return;
    currentState = state;
    lastRenderedVersion = Number(state.version ?? lastRenderedVersion);
    serverOffset = (state.serverTime || Date.now()) - Date.now();
    applyCollegeBrand(state.settings || {});

    if (!state.me && playerId) {
      localStorage.removeItem('techQuizPlayerId');
      playerId = '';
      if (fallbackPollTimer) clearInterval(fallbackPollTimer);
      showJoinForm();
      return;
    }

    const renderKey = makeRenderKey(state);
    if (state.phase === 'question' && renderKey === lastRenderKey) {
      updateStudentTimer(state);
      return;
    }
    lastRenderKey = renderKey;

    if (state.me && state.me.kicked) {
      setHtml('playerContent', '<div class="notice bad center"><h2>⛔ تم استبعادك من المسابقة</h2><p>إذا كان هذا بالخطأ، اطلب من المنظم الضغط على زر الإرجاع لك من لوحة الإدارة.</p></div>');
      return;
    }

    if (state.phase === 'question' && state.currentQuestion) renderQuestion(state);
    else if (state.phase === 'reveal' && state.currentQuestion) renderReveal(state);
    else if (state.phase === 'finished') renderFinished(state);
    else renderLobby(state);
  } catch (err) {
    console.error('render error:', err);
    showSmallError('خطأ عرض بسيط تم تجاوزه. حدث الصفحة مرة واحدة إذا استمر.');
  }
}

function renderLobby(state) {
  selectedOption = null;
  answeringNow = false;
  clearInterval(tickTimer);
  const me = state.me || {};
  const next = state.nextQuestionPreview;
  setHtml('playerContent', `
    <div class="center animate-fade-up">
      <div class="waiting-icon floaty">⌛</div>
      <h2>انتظر بدء السؤال</h2>
      <p class="muted">الحالة الحالية: ${escapeHtml(phaseArabic(state.phase))}</p>
      ${next ? `<div class="notice ok">📌 السؤال التالي: رقم ${next.number} من ${next.totalQuestions} - ${escapeHtml(cleanText(next.category))} - الوقت ${next.timeLimit} ثانية</div>` : ''}
      <div class="notice warn" style="margin-top:10px">⚠️ ممنوع مغادرة الصفحة أو تغيير التطبيق أثناء السؤال.</div>
      <div class="notice" style="margin-top:10px">قاعدة فك التعادل: ${escapeHtml(state.tieBreakRule || '')}</div>
      <hr>
      <div class="stats" style="grid-template-columns:repeat(3,1fr)">
        <div class="stat"><b>${me.score || 0}</b><span>نقاطك</span></div>
        <div class="stat"><b>${me.correct || 0}</b><span>إجابات صحيحة</span></div>
        <div class="stat"><b>${me.rank || '-'}</b><span>ترتيبك</span></div>
      </div>
    </div>`);
}

function resultMessage(ans, points) {
  if (ans && ans.disqualified) return `<div class="notice bad">⛔ تم استبعادك من هذا السؤال.<br>السبب: ${escapeHtml(ans.reason || 'الخروج من الصفحة')}</div>`;
  if (ans) return `<div class="notice ok">✅ تم تسجيل إجابتك بنجاح. قيمة السؤال ${points} نقطة. لا تغادر الصفحة حتى نهاية السؤال.</div>`;
  if (answeringNow) return '<div class="notice ok">⏳ جاري تسجيل الإجابة...</div>';
  return '<div class="notice warn">🚨 انتبه: أي خروج من الصفحة أو تغيير للتطبيق أثناء الوقت قد يؤدي لاستبعادك من هذا السؤال.</div>';
}

function renderQuestion(state) {
  const q = state.currentQuestion || {};
  const ans = state.myAnswer;
  const locked = !!ans || answeringNow;
  const remainingMs = Math.max(0, (state.endsAt || 0) - (state.serverTime || Date.now()));
  const seconds = Math.ceil(remainingMs / 1000);
  const optionsArray = Array.isArray(q.options) ? q.options : [];
  const options = optionsArray.map((opt, i) => {
    const cls = selectedOption === i || (ans && ans.optionIndex === i) ? 'selected' : '';
    return `<button type="button" ${locked ? 'disabled' : ''} class="${cls}" data-option="${i}"><span class="letter">${String.fromCharCode(65 + i)}</span> ${escapeHtml(cleanText(opt, ''))}</button>`;
  }).join('');

  setHtml('playerContent', `
    <div class="category">${escapeHtml(cleanText(q.category))} - سؤال ${q.number || 1}/${q.totalQuestions || 1}</div>
    <div class="big-timer" id="studentTimer">${seconds}</div>
    <div class="timer-wrap"><div id="studentTimerBar" class="timer-bar"></div></div>
    <h2 class="student-question">${escapeHtml(cleanText(q.text))}</h2>
    <div class="mobile-options">${options}</div>
    <div style="height:12px"></div>
    ${resultMessage(ans, q.points || 100)}
    <div class="footer-note">النظام الواقعي: الإجابة الصحيحة = ${q.points || 100} نقطة، والسرعة تُستخدم لفك التعادل وتحديد فائز السؤال.</div>`);

  document.querySelectorAll('[data-option]').forEach(btn => btn.addEventListener('click', () => chooseOption(Number(btn.dataset.option))));
  updateStudentTimer(state);
  clearInterval(tickTimer);
  tickTimer = setInterval(() => updateStudentTimer(currentState), 250);
}

function updateStudentTimer(state) {
  if (!state || state.phase !== 'question') return;
  const q = state.currentQuestion || {};
  const timer = document.getElementById('studentTimer');
  const bar = document.getElementById('studentTimerBar');
  const remaining = Math.max(0, (state.endsAt || 0) - serverNow());
  const seconds = Math.ceil(remaining / 1000);
  const total = Math.max(1000, Number(q.timeLimit || 30) * 1000);
  const width = Math.max(0, Math.min(100, (remaining / total) * 100));
  if (timer) timer.textContent = String(Math.max(0, seconds));
  if (bar) bar.style.width = `${width}%`;
}

async function chooseOption(index) {
  if (!currentState || currentState.phase !== 'question' || answeringNow) return;
  selectedOption = index;
  answeringNow = true;
  renderQuestion(currentState);
  try {
    const res = await api('/api/player/answer', { playerId, questionId: currentState.currentQuestion.id, optionIndex: index });
    if (res && res.answer && currentState && currentState.currentQuestion) {
      currentState.myAnswer = res.answer;
      lastRenderKey = '';
      answeringNow = false;
      render(currentState);
    }
  } catch (err) {
    answeringNow = false;
    render(currentState);
    showSmallError(err.message);
  }
}

function renderReveal(state) {
  clearInterval(tickTimer);
  answeringNow = false;
  const q = state.currentQuestion || {};
  const ans = state.myAnswer;
  const optionsArray = Array.isArray(q.options) ? q.options : [];
  const options = optionsArray.map((opt, i) => {
    let cls = '';
    if (i === q.correctIndex) cls = 'correct';
    else if (ans && ans.optionIndex === i) cls = 'wrong';
    return `<div class="option ${cls}"><span class="letter">${String.fromCharCode(65 + i)}</span><span>${escapeHtml(cleanText(opt, ''))}</span></div>`;
  }).join('');
  let result = '<div class="notice">ℹ️ لم تجب على هذا السؤال.</div>';
  if (ans && ans.disqualified) result = `<div class="notice bad">⛔ استبعاد من السؤال: ${escapeHtml(ans.reason || '')}</div>`;
  else if (ans && ans.isCorrect) result = `<div class="notice ok">🎉 إجابة صحيحة! حصلت على ${ans.points} نقطة.</div>`;
  else if (ans) result = '<div class="notice bad">❌ إجابة غير صحيحة.</div>';

  const topCorrect = state.stats && state.stats.topCorrect;
  const bonusBox = topCorrect
    ? `<div class="notice ok">⭐ فائز هذا السؤال هو <strong>${escapeHtml(topCorrect.name)}</strong> خلال ${(topCorrect.responseTimeMs / 1000).toFixed(2)} ثانية.</div>`
    : '';
  const me = state.me || {};

  setHtml('playerContent', `
    <div class="category">انتهى السؤال ${q.number || 1}/${q.totalQuestions || 1}</div>
    <h2 class="student-question">${escapeHtml(cleanText(q.text))}</h2>
    <div class="options">${options}</div>
    <div style="height:12px"></div>
    ${result}
    ${bonusBox}
    ${q.explanation ? `<p class="footer-note">${escapeHtml(q.explanation)}</p>` : ''}
    <hr>
    <div class="stats" style="grid-template-columns:repeat(3,1fr)"><div class="stat"><b>${me.score || 0}</b><span>نقاطك</span></div><div class="stat"><b>${me.correct || 0}</b><span>صحيح</span></div><div class="stat"><b>${me.rank || '-'}</b><span>ترتيبك</span></div></div>`);
}

function buildShareMessage(state) {
  const template = (state.settings && state.settings.shareMessage) || 'أنا {name} شاركت في {event} داخل {college} وحصلت على {score} نقطة والترتيب {rank}.';
  const me = state.me || {};
  return template
    .replaceAll('{name}', me.name || playerName || 'مشارك')
    .replaceAll('{score}', String(me.score || 0))
    .replaceAll('{rank}', String(me.rank || '-'))
    .replaceAll('{event}', (state.settings && state.settings.eventTitle) || 'المسابقة')
    .replaceAll('{college}', (state.settings && state.settings.collegeName) || 'الكلية');
}

function shareLinks(text) {
  const encoded = encodeURIComponent(text);
  return {
    whatsapp: `https://wa.me/?text=${encoded}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(location.origin)}&quote=${encoded}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(location.origin)}&text=${encoded}`
  };
}

async function nativeShare() {
  if (!currentState) return;
  const text = buildShareMessage(currentState);
  if (navigator.share) {
    try { await navigator.share({ text, title: (currentState.settings && currentState.settings.eventTitle) || 'المسابقة' }); } catch {}
  } else {
    navigator.clipboard && navigator.clipboard.writeText(text).catch(() => {});
    showSmallError('تم نسخ الرسالة.');
  }
}

function renderFinished(state) {
  clearInterval(tickTimer);
  answeringNow = false;
  const text = buildShareMessage(state);
  const links = shareLinks(text);
  const me = state.me || {};
  const top = (state.leaderboard || []).slice(0, 5).map(r => `<div class="rank-row ${r.rank === 1 ? 'rank-first' : r.rank === 2 ? 'rank-second' : r.rank === 3 ? 'rank-third' : ''}"><span class="rank-num">${r.rank === 1 ? '👑' : '#' + r.rank}</span><span>${escapeHtml(r.name)}<br><small>${escapeHtml(r.team || '')}</small></span><span class="score">${r.score}</span></div>`).join('');
  const logo = state.settings && state.settings.collegeLogoUrl ? `<div class="college-end-logo-wrap"><img class="college-end-logo" src="${state.settings.collegeLogoUrl}" alt="college logo"></div>` : '';
  setHtml('playerContent', `
    <div class="center animate-fade-up">
      <div class="confetti pop-celebrate">🏆</div>
      ${logo}
      <h2>انتهت المسابقة</h2>
      <p class="muted">شكرا لمشاركتك.</p>
    </div>
    <div class="notice ok">${escapeHtml(state.tieBreakRule || '')}</div>
    <div class="stats" style="grid-template-columns:repeat(3,1fr)"><div class="stat"><b>${me.score || 0}</b><span>نقاطك</span></div><div class="stat"><b>${me.correct || 0}</b><span>إجابات صحيحة</span></div><div class="stat"><b>${me.rank || '-'}</b><span>ترتيبك</span></div></div>
    <hr>
    <h3>شارك نتيجتك</h3>
    <textarea id="shareTextBox">${escapeHtml(text)}</textarea>
    <div class="controls" style="margin-top:10px">
      <button id="nativeShareBtn" class="ok">مشاركة عامة</button>
      <a href="${links.whatsapp}" target="_blank"><button class="secondary">واتساب</button></a>
      <a href="${links.facebook}" target="_blank"><button class="secondary">فيسبوك</button></a>
      <a href="${links.telegram}" target="_blank"><button class="secondary">تيليجرام</button></a>
      <button id="copyShareBtn" class="secondary">نسخ الرسالة</button>
    </div>
    <hr><h3>أفضل المشاركين</h3><div class="leaderboard">${top || '<p class="muted">لا توجد نتائج بعد.</p>'}</div>`);
  const native = document.getElementById('nativeShareBtn');
  const copy = document.getElementById('copyShareBtn');
  if (native) native.addEventListener('click', nativeShare);
  if (copy) copy.addEventListener('click', () => {
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => showSmallError('تم نسخ الرسالة.')).catch(() => {});
  });
}

function reportCheat(reason, useBeacon = false) {
  if (!currentState || currentState.phase !== 'question' || !currentState.currentQuestion || !playerId) return;
  const qid = currentState.currentQuestion.id;
  const key = qid + ':' + reason;
  if (cheatSentForQuestion.has(key)) return;
  cheatSentForQuestion.add(key);
  const payload = { playerId, questionId: qid, reason };
  if (useBeacon && navigator.sendBeacon) {
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    navigator.sendBeacon('/api/player/cheat', blob);
  } else {
    api('/api/player/cheat', payload).catch(() => {});
  }
}

// Gentle mobile anti-cheat: avoid false disqualifications from alerts, keyboard focus, address bar, or weak Wi-Fi.
window.addEventListener('pagehide', () => reportCheat('page_closed_or_refreshed', true));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    hiddenSince = Date.now();
    setTimeout(() => {
      if (document.visibilityState === 'hidden' && hiddenSince && Date.now() - hiddenSince > 1200) {
        reportCheat('tab_or_app_hidden', true);
      }
    }, 1500);
  } else {
    hiddenSince = 0;
  }
});

const joinBtn = document.getElementById('joinBtn');
const studentName = document.getElementById('studentName');
const studentTeamEl = document.getElementById('studentTeam');
const studentCodeEl = document.getElementById('studentCode');
if (joinBtn) joinBtn.addEventListener('click', join);
[studentName, studentTeamEl, studentCodeEl].filter(Boolean).forEach(el => el.addEventListener('keydown', e => { if (e.key === 'Enter') join(); }));

fetch(`/api/state?role=player&v=${VERSION}&t=${Date.now()}`, { cache: 'no-store' })
  .then(r => r.json())
  .then(s => applyCollegeBrand(s.settings || {}))
  .catch(() => {});

if (playerId && playerName) {
  showApp();
  startFallbackPolling();
  connect();
}
