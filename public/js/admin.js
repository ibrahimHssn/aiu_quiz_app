'use strict';

const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('techQuizAdminToken') || '';
let state = null;
let es = null;
let editingQuestionIndex = null;
let pendingCollegeLogoDataUrl = null;
let fallbackPollTimer = null;
let lastRenderedVersion = -1;
const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>\"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}
function escapeAttr(s) { return escapeHtml(s).replace(/'/g, '&#39;'); }
function formatMs(ms) { return ms === null || ms === undefined ? '-' : `${Number(ms)}ms`; }
function phaseArabic(phase) {
  return { lobby: 'انتظار', question: 'سؤال مفتوح', reveal: 'عرض الإجابة', finished: 'انتهت' }[phase] || phase;
}
async function post(path, data) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data || {})
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload.error || 'حدث خطأ.');
  return payload;
}
async function action(name, payload = {}) {
  try {
    await post('/api/admin/action', { token, action: name, payload });
  } catch (err) {
    alert(err.message);
  }
}

async function login() {
  try {
    $('loginBtn').disabled = true;
    const res = await post('/api/admin/login', { pin: $('pinInput').value });
    token = res.token;
    localStorage.setItem('techQuizAdminToken', token);
    showAdmin();
    connectSse();
    if (res.state) render(res.state);
  } catch (err) {
    $('loginMsg').textContent = err.message;
  } finally {
    $('loginBtn').disabled = false;
  }
}

function showAdmin() {
  $('loginBox').classList.add('hidden');
  $('adminApp').classList.remove('hidden');
}

function connectSse() {
  if (!token) return;
  if (es) es.close();
  es = new EventSource(`/events?role=admin&token=${encodeURIComponent(token)}`);
  es.onmessage = (ev) => render(JSON.parse(ev.data));
  startFallbackPolling();
  es.onerror = async () => {
    $('adminStatus').textContent = ' - إعادة الاتصال...';
    try {
      const r = await fetch(`/api/admin/state?token=${encodeURIComponent(token)}`);
      if (r.status === 403) {
        localStorage.removeItem('techQuizAdminToken');
        token = '';
        if (es) es.close();
        $('adminApp').classList.add('hidden');
        $('loginBox').classList.remove('hidden');
        $('loginMsg').textContent = 'انتهت جلسة الإدارة. سجل الدخول مرة أخرى.';
      }
    } catch {}
  };
}


function startFallbackPolling() {
  if (!token) return;
  if (fallbackPollTimer) clearInterval(fallbackPollTimer);
  fallbackPollTimer = setInterval(async () => {
    try {
      const r = await fetch(`/api/admin/state?token=${encodeURIComponent(token)}&t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) return;
      const s = await r.json();
      if (!state || s.version !== lastRenderedVersion || s.phase !== state.phase || s.activeQuestionId !== state.activeQuestionId) render(s);
    } catch {}
  }, 1000);
}

function setCollegePreview(src) {
  const wrap = $('collegeImagePreviewWrap');
  const img = $('collegeImagePreview');
  if (src) {
    img.src = src;
    wrap.classList.remove('hidden');
  } else {
    img.removeAttribute('src');
    wrap.classList.add('hidden');
  }
}

function render(newState) {
  state = newState;
  lastRenderedVersion = Number(state.version ?? lastRenderedVersion);
  $('adminStatus').textContent = ' - متصل';
  $('statPlayers').textContent = state.playersCount || 0;
  $('statPhase').textContent = phaseArabic(state.phase);
  $('statQuestion').textContent = `${(state.currentIndex || 0) + 1}/${(state.questions || []).length}`;
  $('eventTitleInput').value = state.settings.eventTitle || '';
  $('collegeNameInput').value = state.settings.collegeName || '';
  $('shareMessageInput').value = state.settings.shareMessage || '';
  $('strictDisconnectInput').checked = !!state.settings.strictDisconnect;
  $('lockJoinAfterStartInput').checked = state.settings.lockJoinAfterStart !== false;
  $('requireStudentCodeInput').checked = !!state.settings.requireStudentCode;
  $('enforceStudentRosterInput').checked = !!state.settings.enforceStudentRoster;
  $('maxPlayersInput').value = state.settings.maxPlayers || 120;
  $('disconnectGraceMsInput').value = state.settings.disconnectGraceMs || 7000;
  if (!pendingCollegeLogoDataUrl) setCollegePreview(state.settings.collegeLogoUrl || '');
  $('downloadCsv').href = `/api/admin/export.csv?token=${encodeURIComponent(token)}`;
  $('downloadJson').href = `/api/admin/export.json?token=${encodeURIComponent(token)}`;
  $('openReport').href = `/api/admin/report.html?token=${encodeURIComponent(token)}`;
  $('downloadStudentsTemplate').href = `/api/admin/students-template.csv?token=${encodeURIComponent(token)}`;
  $('downloadQuestionsTemplate').href = `/api/admin/questions-template.csv?token=${encodeURIComponent(token)}`;
  renderLinks();
  renderPreview();
  renderPlayers();
  renderQuestions();
  renderLeaderboard();
  renderDiagnostics();
  renderStudentRoster();
  renderAnalytics();
}


function renderLinks() {
  const port = location.port || '3000';
  $('joinUrl').value = `${location.origin}/join.html`;
  const links = (state.localIps || []).map(ip => `http://${ip}:${port}/join.html`);
  const preferred = links[0] || `${location.origin}/join.html`;
  const html = links.map(u => {
    const safe = escapeAttr(u);
    return `<div class="copy-box" style="margin:8px 0"><input readonly value="${safe}" class="ltr"><button class="secondary" data-copy-url="${safe}">نسخ</button></div>`;
  }).join('');
  $('networkLinks').innerHTML = html || '<span class="muted">لم يتم العثور على IP للشبكة. تأكد أنك متصل بالواي فاي.</span>';
  document.querySelectorAll('[data-copy-url]').forEach(btn => btn.addEventListener('click', () => navigator.clipboard.writeText(btn.dataset.copyUrl)));
  const qr = $('joinQr');
  const wrap = $('qrWrap');
  if (qr && wrap) {
    qr.src = `/api/qr.svg?text=${encodeURIComponent(preferred)}`;
    wrap.classList.remove('hidden');
  }
}

function renderDiagnostics() {
  const d = state.diagnostics || {};
  const items = [
    ['الطلاب النشطون', d.activePlayers ?? state.playersCount ?? 0],
    ['متصلون الآن', d.connectedPlayers ?? 0],
    ['نشطون آخر 15 ثانية', d.recentPlayers ?? 0],
    ['غير مستقرين', d.stalePlayers ?? 0],
    ['اتصالات Realtime', d.sseClients ?? 0],
    ['طلاب Realtime', d.sseByRole ? (d.sseByRole.player || 0) : 0],
    ['متوسط التأخير', formatMs(d.averageLatencyMs)],
    ['حفظ الحالة', d.stateSavedAt ? new Date(d.stateSavedAt).toLocaleTimeString() : '-'],
    ['النسخ الاحتياطية', d.snapshots ?? 0],
    ['أكواد الطلاب', d.rosterSize ?? 0]
  ];
  const ok = Number(d.activePlayers || 0) === 0 || Number(d.recentPlayers || 0) >= Math.max(1, Number(d.activePlayers || 0) - 3);
  $('diagnosticsBox').innerHTML = `<div class="notice ${ok ? 'ok' : 'warn'}" style="grid-column:1/-1">${ok ? 'الشبكة تبدو مستقرة.' : 'يوجد طلاب غير مستقرين، راجع شبكة Wi‑Fi قبل بدء السؤال.'}</div>` +
    items.map(([k, v]) => `<div class="stat"><b>${escapeHtml(v)}</b><span>${escapeHtml(k)}</span></div>`).join('');
}

function renderPreview() {
  const q = state.currentQuestion || state.nextQuestionPreview;
  let text = '<strong>جاهز للانطلاق</strong><br><small>ابدأ السؤال عندما يصبح المشاركون جاهزين.</small>';
  if (q && q.text) {
    text = `<strong>السؤال ${(state.currentIndex || 0) + 1}:</strong><br>${escapeHtml(q.text)}<br><small>${escapeHtml(q.category || '')} - ${q.timeLimit} ثانية - ${q.points} نقطة</small>`;
  } else if (q) {
    text = `<strong>السؤال القادم:</strong> ${(state.currentIndex || 0) + 1}/${(state.questions || []).length}<br><small>${escapeHtml(q.category || '')} - ${q.timeLimit} ثانية</small>`;
  }
  text += `<div class="footer-note" style="margin-top:10px">قاعدة فك التعادل: ${escapeHtml(state.tieBreakRule || '')}</div>`;
  $('currentPreview').innerHTML = text;
  $('startBtn').disabled = state.phase === 'question' || !(state.questions || []).length;
  $('revealBtn').disabled = state.phase !== 'question';
  $('prevBtn').disabled = (state.currentIndex || 0) <= 0 || state.phase === 'question';
  $('nextBtn').disabled = (state.currentIndex || 0) >= (state.questions || []).length - 1 || state.phase === 'question';
}

function currentAnswerFor(playerId) {
  const q = state.currentQuestion || (state.questions || [])[state.currentIndex];
  if (!q) return null;
  return ((state.answers && state.answers[q.id]) || {})[playerId] || null;
}

function playerActions(p, ans) {
  if (p.kicked) {
    return `<button class="ok" data-restore="${p.id}">إرجاع للمسابقة</button>`;
  }
  const buttons = [];
  if (ans && ans.disqualified && state.phase === 'question') {
    buttons.push(`<button class="ok" data-undo-dq="${p.id}">إلغاء الاستبعاد</button>`);
  } else if (state.phase === 'question') {
    buttons.push(`<button class="secondary" data-dq="${p.id}">DQ للسؤال</button>`);
  }
  if (p.studentCode) buttons.push(`<button class="warn" data-release="${p.id}">إعادة دخول</button>`);
  buttons.push(`<button class="danger" data-kick="${p.id}">استبعاد كامل</button>`);
  return buttons.join(' ');
}

function renderPlayers() {
  const players = state.players || [];
  $('playersBody').innerHTML = players.map(p => {
    const ans = currentAnswerFor(p.id);
    let status = p.kicked
      ? '<span class="tag bad">مستبعد من المسابقة</span>'
      : (p.connected ? '<span class="tag ok">متصل</span>' : '<span class="tag warn">غير متصل</span>');
    let ansText = '<span class="muted">لا توجد</span>';
    if (ans) {
      if (ans.disqualified) ansText = `<span class="tag bad">DQ: ${escapeHtml(ans.reason || '')}</span>`;
      else ansText = `<span class="tag ${ans.isCorrect ? 'ok' : 'bad'}">${letters[ans.optionIndex] || ans.optionIndex} - ${ans.isCorrect ? 'صحيح' : 'خطأ'} - ${ans.points} نقطة</span>`;
    }
    return `<tr>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td>${escapeHtml(p.team || '')}</td>
      <td>${escapeHtml(p.studentCode || '')}</td>
      <td>${status}</td>
      <td>${p.totalScore || 0}<br><small class="muted">صحيح: ${p.correctCount || 0} | زمن صحيح: ${((p.totalCorrectResponseMs || 0) / 1000).toFixed(2)}ث</small></td>
      <td>${ansText}</td>
      <td>${playerActions(p, ans)}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="muted">لا يوجد طلاب بعد.</td></tr>';

  document.querySelectorAll('[data-dq]').forEach(btn => btn.addEventListener('click', () => action('dqCurrent', { playerId: btn.dataset.dq })));
  document.querySelectorAll('[data-kick]').forEach(btn => btn.addEventListener('click', () => action('kick', { playerId: btn.dataset.kick })));
  document.querySelectorAll('[data-restore]').forEach(btn => btn.addEventListener('click', () => action('restore', { playerId: btn.dataset.restore })));
  document.querySelectorAll('[data-release]').forEach(btn => btn.addEventListener('click', () => { if (confirm('هل تريد تحرير كود هذا الطالب ليتمكن من الدخول من جديد؟')) action('releaseStudentAccess', { playerId: btn.dataset.release }); }));
  document.querySelectorAll('[data-undo-dq]').forEach(btn => btn.addEventListener('click', () => action('undoDqCurrent', { playerId: btn.dataset.undoDq })));
}

function enterEditMode(index) {
  const q = (state.questions || [])[index];
  if (!q) return;
  editingQuestionIndex = index;
  $('questionFormMode').textContent = `وضع تعديل السؤال رقم ${index + 1}`;
  $('questionFormMode').className = 'notice warn';
  $('qCategory').value = q.category || '';
  $('qText').value = q.text || '';
  $('qOptions').value = (q.options || []).join('\n');
  $('qCorrect').value = Number(q.correctIndex) + 1;
  $('qTime').value = q.timeLimit || 30;
  $('qPoints').value = q.points || 100;
  $('qExplanation').value = q.explanation || '';
  $('addQuestionBtn').textContent = 'حفظ التعديل';
  $('cancelEditQuestionBtn').classList.remove('hidden');
  switchTab('questionsTab');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function clearQuestionForm() {
  ['qCategory', 'qText', 'qOptions', 'qExplanation'].forEach(id => $(id).value = '');
  $('qCorrect').value = '1';
  $('qTime').value = '30';
  $('qPoints').value = '100';
  editingQuestionIndex = null;
  $('questionFormMode').textContent = 'وضع إضافة سؤال جديد';
  $('questionFormMode').className = 'notice ok';
  $('addQuestionBtn').textContent = 'إضافة السؤال';
  $('cancelEditQuestionBtn').classList.add('hidden');
}

function renderQuestions() {
  const list = state.questions || [];
  $('questionsList').innerHTML = list.map((q, i) => `
    <div class="rank-row" style="grid-template-columns:42px 1fr auto auto">
      <span class="rank-num">${i + 1}</span>
      <span><strong>${escapeHtml(q.text)}</strong><br><small>${escapeHtml(q.category || '')} - ${q.timeLimit}s - correct: ${letters[q.correctIndex] || q.correctIndex}</small></span>
      <button class="secondary" data-edit-question="${i}">تعديل</button>
      <button class="danger" data-delete-question="${i}">حذف</button>
    </div>`).join('') || '<p class="muted">لا توجد أسئلة.</p>';

  document.querySelectorAll('[data-delete-question]').forEach(btn => btn.addEventListener('click', () => {
    if (confirm('هل تريد حذف هذا السؤال؟')) action('deleteQuestion', { index: Number(btn.dataset.deleteQuestion) });
  }));
  document.querySelectorAll('[data-edit-question]').forEach(btn => btn.addEventListener('click', () => enterEditMode(Number(btn.dataset.editQuestion))));
}

function renderLeaderboard() {
  const note = `<div class="notice ok" style="margin-bottom:10px">${escapeHtml(state.tieBreakRule || '')}</div>`;
  const html = (state.leaderboard || []).map(r => `
    <div class="rank-row ${r.rank === 1 ? 'top-rank' : ''}">
      <span class="rank-num">#${r.rank}</span>
      <span>${escapeHtml(r.name)}<br><small>${escapeHtml(r.team || '')} - صحيح: ${r.correct} - DQ: ${r.dq} - زمن الإجابات الصحيحة: ${(r.totalResponseMs / 1000).toFixed(2)}ث</small></span>
      <span class="score">${r.score}</span>
    </div>`).join('') || '<p class="muted">لا توجد نتائج بعد.</p>';
  $('adminLeaderboard').innerHTML = note + html;
}


function renderStudentRoster() {
  const list = state.studentRoster || [];
  const rows = list.map(item => {
    const status = item.usedByActive ? '<span class="tag ok">داخل الآن</span>' : (item.usedBy ? '<span class="tag warn">تم تحرير/مستبعد</span>' : '<span class="tag">لم يدخل</span>');
    return `<tr><td class="ltr">${escapeHtml(item.code || '')}</td><td>${escapeHtml(item.name || '')}</td><td>${escapeHtml(item.team || '')}</td><td>${status}${item.usedByName ? `<br><small>${escapeHtml(item.usedByName)}</small>` : ''}</td><td>${item.usedBy ? `<button class="warn" data-release-roster-player="${escapeAttr(item.usedBy)}">إعادة دخول</button>` : ''}</td></tr>`;
  }).join('') || '<tr><td colspan="5" class="muted">لا توجد قائمة طلاب رسمية بعد.</td></tr>';
  $('studentRosterBody').innerHTML = rows;
  document.querySelectorAll('[data-release-roster-player]').forEach(btn => btn.addEventListener('click', () => action('releaseStudentAccess', { playerId: btn.dataset.releaseRosterPlayer })));
}

function renderAnalytics() {
  const list = state.analytics || [];
  $('analyticsBox').innerHTML = list.map(a => {
    const q = (state.questions || [])[a.number - 1] || {};
    const options = (q.options || []).map((opt, i) => {
      const count = (a.optionCounts || [])[i] || 0;
      const mark = i === a.correctIndex ? '✅' : (i === a.mostWrongIndex ? '⚠️' : '');
      return `<small>${mark} ${letters[i] || i}: ${escapeHtml(opt)} — ${count}</small>`;
    }).join('<br>');
    return `<div class="rank-row" style="grid-template-columns:60px 1fr auto">
      <span class="rank-num">Q${a.number}</span>
      <span><strong>${escapeHtml(a.text || '')}</strong><br>${options}<br><small class="muted">إجابات: ${a.answered} | لم يجب: ${a.notAnswered} | DQ: ${a.disqualified} | متوسط الزمن: ${a.averageResponseMs === null ? '-' : (a.averageResponseMs / 1000).toFixed(2) + 'ث'}</small></span>
      <span class="score">${a.correctRate}%</span>
    </div>`;
  }).join('') || '<p class="muted">لا يوجد تحليل بعد.</p>';
}

function readQuestionForm() {
  const options = $('qOptions').value.split('\n').map(x => x.trim()).filter(Boolean);
  return {
    category: $('qCategory').value.trim() || 'General',
    text: $('qText').value.trim(),
    options,
    correctIndex: Number($('qCorrect').value) - 1,
    timeLimit: Number($('qTime').value || 30),
    points: Number($('qPoints').value || 100),
    explanation: $('qExplanation').value.trim()
  };
}

function switchTab(tabId) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabId));
  document.querySelectorAll('.tabPage').forEach(p => p.classList.toggle('hidden', p.id !== tabId));
}

async function saveSettings() {
  const payload = {
    eventTitle: $('eventTitleInput').value,
    collegeName: $('collegeNameInput').value,
    shareMessage: $('shareMessageInput').value,
    strictDisconnect: $('strictDisconnectInput').checked,
    lockJoinAfterStart: $('lockJoinAfterStartInput').checked,
    requireStudentCode: $('requireStudentCodeInput').checked,
    enforceStudentRoster: $('enforceStudentRosterInput').checked,
    maxPlayers: Number($('maxPlayersInput').value || 120),
    disconnectGraceMs: Number($('disconnectGraceMsInput').value || 7000)
  };
  if (pendingCollegeLogoDataUrl !== null) payload.collegeLogoDataUrl = pendingCollegeLogoDataUrl;
  await action('setSettings', payload);
  pendingCollegeLogoDataUrl = null;
}

$('loginBtn').addEventListener('click', login);
$('pinInput').addEventListener('keydown', e => { if (e.key === 'Enter') login(); });
$('startBtn').addEventListener('click', () => action('startCurrent'));
$('revealBtn').addEventListener('click', () => action('reveal'));
$('prevBtn').addEventListener('click', () => action('previous'));
$('nextBtn').addEventListener('click', () => action('next'));
$('finishBtn').addEventListener('click', () => { if (confirm('إنهاء المسابقة وعرض النتائج؟')) action('finish'); });
$('addTimeBtn').addEventListener('click', () => action('addTime', { seconds: 10 }));
$('restartQuestionBtn').addEventListener('click', () => { if (confirm('إعادة السؤال الحالي ستمسح إجابات هذا السؤال فقط. متابعة؟')) action('restartCurrent'); });
$('cancelQuestionBtn').addEventListener('click', () => { if (confirm('إلغاء السؤال الحالي ومسح إجاباته؟')) action('cancelCurrent'); });
$('forceBackupBtn').addEventListener('click', () => action('forceBackup'));
$('saveSettingsBtn').addEventListener('click', saveSettings);
$('addQuestionBtn').addEventListener('click', async () => {
  const question = readQuestionForm();
  if (editingQuestionIndex === null) await action('addQuestion', { question });
  else await action('updateQuestion', { index: editingQuestionIndex, question });
  clearQuestionForm();
});
$('cancelEditQuestionBtn').addEventListener('click', clearQuestionForm);
$('exportQuestionsBtn').addEventListener('click', () => { $('questionsJson').value = JSON.stringify(state.questions || [], null, 2); });
$('importQuestionsBtn').addEventListener('click', () => {
  try {
    const questions = JSON.parse($('questionsJson').value);
    if (!confirm('سيتم استبدال كل الأسئلة الحالية. هل أنت متأكد؟')) return;
    action('setQuestions', { questions });
    clearQuestionForm();
  } catch {
    alert('JSON غير صحيح.');
  }
});
$('importQuestionsCsvBtn').addEventListener('click', () => {
  if (!confirm('سيتم استيراد أسئلة CSV من المربع واستبدال كل الأسئلة الحالية. هل أنت متأكد؟')) return;
  action('importQuestionsCsv', { text: $('questionsJson').value });
});
$('importRosterBtn').addEventListener('click', () => {
  if (!confirm('استيراد قائمة الطلاب سيستبدل القائمة الحالية. متابعة؟')) return;
  action('setStudentRoster', { text: $('studentRosterText').value });
});
$('clearRosterBtn').addEventListener('click', () => { if (confirm('مسح قائمة الطلاب الرسمية؟')) action('clearStudentRoster'); });
$('resetQuizBtn').addEventListener('click', () => { if (confirm('إعادة المسابقة من البداية؟')) action('resetQuiz'); });
$('resetPlayersBtn').addEventListener('click', () => { if (confirm('حذف كل الطلاب والإجابات؟')) action('resetPlayers'); });
document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
document.querySelectorAll('[data-copy]').forEach(btn => btn.addEventListener('click', () => navigator.clipboard.writeText($(btn.dataset.copy).value)));
$('clearCollegeImageBtn').addEventListener('click', () => { pendingCollegeLogoDataUrl = ''; setCollegePreview(''); });
$('collegeImageInput').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    pendingCollegeLogoDataUrl = String(reader.result || '');
    setCollegePreview(pendingCollegeLogoDataUrl);
  };
  reader.readAsDataURL(file);
});

async function boot() {
  if (!token) {
    $('pinInput').value = '1234';
    return;
  }
  try {
    const r = await fetch(`/api/admin/state?token=${encodeURIComponent(token)}`);
    if (!r.ok) throw new Error('invalid');
    showAdmin();
    render(await r.json());
    connectSse();
  } catch {
    localStorage.removeItem('techQuizAdminToken');
    token = '';
    $('pinInput').value = '1234';
  }
}

boot();
