const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

const LECTURER_PASSWORD = process.env.LECTURER_PASSWORD || 'lecturer123';
const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const sessions = new Map(); // token -> { role, createdAt }
const rateHits = new Map(); // key -> { count, resetAt }

// In-memory store (prototype)
const exams = new Map(); // examId -> exam
const flags = []; // { id, examId, ... }
const students = new Map(); // key `${examId}:${studentId}` -> student record
const studentTokens = new Map(); // token -> { examId, studentId, studentName }
const submissions = new Map(); // key `${examId}:${studentId}` -> graded submission

const CLIENT_IP = (req) => req.ip || req.socket.remoteAddress || 'unknown';
const ALLOWED_TYPES = new Set(['session_started','tab_switch','returned_to_tab','window_blur','split_screen','window_resized','copy','cut','paste','screenshot','print_attempt','context_menu','large_selection','page_unload','submission','opened_external_exam','fullscreen_exit','fullscreen_enter']);
const ALLOWED_SEVERITIES = new Set(['danger','warning','info']);
const VIOLATION_TYPES = new Set(['tab_switch','window_blur','split_screen','window_resized','copy','cut','paste','screenshot','print_attempt','page_unload','fullscreen_exit']);

function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const entry = rateHits.get(key);
  if (!entry || now >= entry.resetAt) {
    rateHits.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  entry.count += 1;
  return entry.count <= max;
}

function cleanText(value, max = 200) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function uid(prefix = '') {
  return prefix + crypto.randomBytes(6).toString('hex');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach((part) => {
    const [k, ...v] = part.trim().split('=');
    if (k) out[k] = decodeURIComponent(v.join('='));
  });
  return out;
}

function getAuth(req) {
  const cookies = parseCookies(req);
  const token = cookies.session;
  if (!token) return null;
  const auth = sessions.get(token);
  if (!auth) return null;
  if (Date.now() - auth.createdAt > SESSION_TTL_MS) {
    sessions.delete(token);
    return null;
  }
  return auth;
}

function requireLecturer(req, res, next) {
  const auth = getAuth(req);
  if (!auth || auth.role !== 'lecturer') {
    return res.status(401).json({ error: 'Lecturer login required' });
  }
  next();
}

// Public requests must present a per-student token when the exam requires one.
function resolveStudent(req, payload) {
  const exam = exams.get(payload.examId);
  if (!exam) return { error: 'Exam not found', status: 404 };
  const token = cleanText(payload.token || req.query.token || '', 80);
  let studentId = cleanText(payload.studentId, 64);
  let studentName = cleanText(payload.studentName, 100);
  if (exam.requireToken) {
    const issued = studentTokens.get(token);
    if (!issued || issued.examId !== exam.id) return { error: 'Invalid or missing student link', status: 403 };
    if (!issued.anonymous) {
      studentId = issued.studentId;
      studentName = issued.studentName;
    }
    // Anonymous links are authorised by the token, but the student enters
    // their own name/ID on the exam page.
  }
  if (!studentId) return { error: 'studentId required', status: 400 };
  return { exam, studentId, studentName };
}

function getExamStats(examId) {
  const examFlags = flags.filter((f) => f.examId === examId);
  const byType = {};
  for (const f of examFlags) byType[f.type] = (byType[f.type] || 0) + 1;
  const examStudents = [...students.values()].filter((s) => s.examId === examId);
  return {
    totalFlags: examFlags.length,
    byType,
    students: examStudents.length,
    activeStudents: examStudents.filter((s) => s.status === 'active').length,
  };
}

function markForQuestion(question) {
  const m = String(question || '').match(/\((\d+(?:\.\d+)?)\s*marks?\)/i);
  const value = m ? Number(m[1]) : 1;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function gradeSubmission(exam, answers) {
  const questions = exam.questions || [];
  const details = questions.map((question, i) => {
    const answer = cleanText(answers[i], 5000);
    const max = markForQuestion(question);
    const key = cleanText((exam.answerKeys || [])[i], 300).toLowerCase();
    const keywords = key.split('|').map((k) => k.trim()).filter(Boolean);
    const graded = keywords.length > 0;
    const matched = keywords.find((k) => answer.toLowerCase().includes(k)) || '';
    return {
      question,
      answer,
      max,
      graded,
      awarded: graded && matched ? max : 0,
      matched,
    };
  });
  const graded = details.filter((d) => d.graded);
  const totalMarks = graded.reduce((sum, d) => sum + d.max, 0);
  const score = graded.reduce((sum, d) => sum + d.awarded, 0);
  const percentage = totalMarks ? Math.round((score / totalMarks) * 100) : null;
  const completion = details.length ? Math.round((details.filter((d) => d.answer).length / details.length) * 100) : 0;
  return { details, score, totalMarks, percentage, completion };
}

function safeExam(exam) {
  return {
    ...exam,
    stats: getExamStats(exam.id),
  };
}

function broadcastToLecturers(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === 1 && client.role === 'lecturer') {
      client.send(msg);
    }
  });
}

function addFlag(flag) {
  const exam = exams.get(flag.examId);
  const record = {
    id: flags.length + 1,
    time: new Date().toISOString(),
    examName: exam ? exam.name : '',
    severity: flag.severity || 'warning',
    ...flag,
  };
  flags.push(record);
  broadcastToLecturers({ type: 'flag', flag: record, exam: exam ? safeExam(exam) : null });
  return record;
}

// --- Auth ---
app.post('/api/login', (req, res) => {
  const ip = CLIENT_IP(req);
  if (!rateLimit('login:' + ip, 8, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  }
  const { password } = req.body || {};
  if (password !== LECTURER_PASSWORD) {
    return res.status(401).json({ error: 'Invalid password' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { role: 'lecturer', createdAt: Date.now() });
  const secure = PUBLIC_BASE.startsWith('https:') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=28800${secure}`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const cookies = parseCookies(req);
  if (cookies.session) sessions.delete(cookies.session);
  res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const auth = getAuth(req);
  res.json({ authenticated: !!(auth && auth.role === 'lecturer'), role: auth?.role || null });
});

app.get('/api/config', (req, res) => {
  res.json({ publicBase: PUBLIC_BASE });
});

// --- Exams (lecturer only) ---
app.post('/api/exams', requireLecturer, (req, res) => {
  const { name, examUrl, platform, notes, questions, questionsText, answerKeys, answerKeysText } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Exam name is required' });
  const rawQuestions = Array.isArray(questions)
    ? questions
    : String(questionsText || '').split(/\r?\n/);
  const cleanQuestions = rawQuestions
    .map((q) => cleanText(q, 500))
    .filter(Boolean)
    .slice(0, 50);
  const rawKeys = Array.isArray(answerKeys)
    ? answerKeys
    : String(answerKeysText || '').split(/\r?\n/);
  const cleanAnswerKeys = rawKeys
    .map((k) => cleanText(k, 300))
    .slice(0, 50);
  const id = uid('exam_');
  const exam = {
    id,
    name: String(name).trim(),
    examUrl: String(examUrl || '').trim(),
    platform: String(platform || 'other').trim(),
    notes: String(notes || '').trim(),
    questions: cleanQuestions,
    answerKeys: cleanAnswerKeys,
    createdAt: new Date().toISOString(),
    createdBy: 'lecturer',
    requireToken: true,
  };
  exams.set(id, exam);
  broadcastToLecturers({ type: 'exam', exam: safeExam(exam) });
  res.json({ ok: true, exam: safeExam(exam) });
});

app.get('/api/exams', requireLecturer, (req, res) => {
  const list = [...exams.values()].map(safeExam).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ exams: list });
});

app.get('/api/exams/:id', requireLecturer, (req, res) => {
  const exam = exams.get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  const examFlags = flags.filter((f) => f.examId === exam.id);
  const examStudents = [...students.values()].filter((s) => s.examId === exam.id);
  const examSubmissions = [...submissions.values()].filter((s) => s.examId === exam.id);
  res.json({ exam: safeExam(exam), flags: examFlags, students: examStudents, submissions: examSubmissions });
});

// Issue a unique, per-student link. The token binds the student to the exam,
// so changing the examId/studentId in the URL cannot impersonate another student.
app.post('/api/exams/:id/students', requireLecturer, (req, res) => {
  const exam = exams.get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  const studentId = cleanText(req.body?.studentId, 64);
  const studentName = cleanText(req.body?.studentName, 100);
  const anonymous = !studentId;
  const token = uid('stk_');
  studentTokens.set(token, {
    examId: exam.id,
    studentId: anonymous ? '' : studentId,
    studentName: anonymous ? '' : (studentName || studentId),
    anonymous,
    createdAt: Date.now(),
  });
  const base = PUBLIC_BASE || `${req.protocol}://${req.get('host')}`;
  const link = `${base}/exam.html?examId=${encodeURIComponent(exam.id)}&token=${encodeURIComponent(token)}`;
  const embed = anonymous
    ? `<script src="${base}/embed.js" data-exam-id="${exam.id}" data-token="${token}" data-student-id="STUDENT_ID" data-student-name="STUDENT_NAME"><\/script>`
    : `<script src="${base}/embed.js" data-exam-id="${exam.id}" data-token="${token}" data-student-id="${studentId}" data-student-name="${studentName || studentId}"><\/script>`;
  res.json({ ok: true, token, studentId, studentName, anonymous, link, embed });
});

// Public exam info for student page (no sensitive data). Requires the issued token when enabled.
app.get('/api/public/exams/:id', (req, res) => {
  const exam = exams.get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  let bound = null;
  if (exam.requireToken) {
    const token = cleanText(req.query.token, 80);
    const issued = studentTokens.get(token);
    if (!issued || issued.examId !== exam.id) return res.status(403).json({ error: 'Invalid or missing student link' });
    if (!issued.anonymous) bound = { studentId: issued.studentId, studentName: issued.studentName };
  }
  res.json({
    exam: {
      id: exam.id,
      name: exam.name,
      examUrl: exam.examUrl,
      platform: exam.platform,
      questions: exam.questions || [],
    },
    student: bound,
  });
});

// --- Student registration / flags (public but token-scoped) ---
app.post('/api/public/students/register', (req, res) => {
  const body = req.body || {};
  const resolved = resolveStudent(req, body);
  if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
  const { exam, studentId, studentName } = resolved;
  const key = `${exam.id}:${studentId}`;
  const existing = students.get(key);
  if (existing?.status === 'terminated') {
    return res.status(403).json({ error: 'Exam attempt terminated', terminated: true });
  }
  const record = {
    ...(existing || {}),
    examId: exam.id,
    studentId,
    name: studentName || existing?.name || studentId,
    status: 'active',
    lastSeen: new Date().toISOString(),
  };
  students.set(key, record);
  broadcastToLecturers({ type: 'student', student: record, exam: safeExam(exam) });
  res.json({ ok: true });
});

app.post('/api/public/students/heartbeat', (req, res) => {
  const body = req.body || {};
  const resolved = resolveStudent(req, body);
  if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
  const key = `${resolved.exam.id}:${resolved.studentId}`;
  const s = students.get(key);
  if (s?.status === 'terminated') {
    return res.status(403).json({ error: 'Exam attempt terminated', terminated: true });
  }
  if (s) {
    s.lastSeen = new Date().toISOString();
    s.status = 'active';
  }
  res.json({ ok: true });
});

// The student page checks this endpoint after it becomes visible again.
app.post('/api/public/students/status', (req, res) => {
  const body = req.body || {};
  const resolved = resolveStudent(req, body);
  if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
  const key = `${resolved.exam.id}:${resolved.studentId}`;
  const student = students.get(key);
  res.json({
    ok: true,
    terminated: student?.status === 'terminated',
    status: student?.status || 'not_registered',
    terminatedAt: student?.terminatedAt || null,
  });
});

app.post('/api/public/flags', (req, res) => {
  const body = req.body || {};
  const ip = CLIENT_IP(req);
  if (!rateLimit('flags:' + ip, 60, 60 * 1000)) {
    return res.status(429).json({ error: 'Too many events' });
  }
  const resolved = resolveStudent(req, body);
  if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
  const type = cleanText(body.type, 40);
  if (!ALLOWED_TYPES.has(type)) return res.status(400).json({ error: 'Unknown event type' });
  const { exam, studentId, studentName } = resolved;
  const key = `${exam.id}:${studentId}`;
  const existing = students.get(key);
  const name = studentName || existing?.name || studentId;

  // A terminated attempt can never be made active by a later browser event.
  if (existing?.status === 'terminated') {
    if (type === 'tab_switch') return res.json({ ok: true, terminated: true });
    return res.status(403).json({ error: 'Exam attempt terminated', terminated: true });
  }

  const now = new Date().toISOString();
  const terminating = type === 'tab_switch';
  const studentRecord = {
    ...(existing || {}),
    examId: exam.id,
    studentId,
    name,
    status: terminating ? 'terminated' : (existing?.status || 'active'),
    lastSeen: now,
    ...(terminating ? { terminatedAt: now, terminationReason: 'tab_switch' } : {}),
  };
  students.set(key, studentRecord);
  if (terminating) {
    broadcastToLecturers({ type: 'student', student: studentRecord, exam: safeExam(exam) });
  }

  // The server, not the browser, determines the severity of a tab departure.
  const requestedSeverity = cleanText(body.severity, 20);
  const severity = terminating
    ? 'danger'
    : (ALLOWED_SEVERITIES.has(requestedSeverity) ? requestedSeverity : 'warning');

  const record = addFlag({
    examId: exam.id,
    studentId,
    studentName: name,
    type,
    detail: cleanText(body.detail, 500),
    severity,
    source: cleanText(body.source, 20) || 'wrapper',
  });
  res.json({ ok: true, flag: record, terminated: terminating });
});

// Store answers and grade them (lecturer-only results).
app.post('/api/public/submissions', (req, res) => {
  const body = req.body || {};
  const resolved = resolveStudent(req, body);
  if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
  const { exam, studentId, studentName } = resolved;
  const existingStudent = students.get(`${exam.id}:${studentId}`);
  if (existingStudent?.status === 'terminated') {
    return res.status(403).json({ error: 'Exam attempt terminated; submission rejected', terminated: true });
  }
  const answers = Array.isArray(body.answers) ? body.answers : [];
  if (!exam.questions || exam.questions.length === 0) {
    return res.status(400).json({ error: 'This exam has no hosted questions to submit' });
  }
  const graded = gradeSubmission(exam, answers.slice(0, 50));
  const flagCount = flags.filter((f) => f.examId === exam.id && f.studentId === studentId && VIOLATION_TYPES.has(f.type)).length;
  const record = {
    examId: exam.id,
    studentId,
    studentName: studentName || studentId,
    ...graded,
    flagCount,
    clean: flagCount === 0,
    submittedAt: new Date().toISOString(),
  };
  submissions.set(`${exam.id}:${studentId}`, record);
  broadcastToLecturers({ type: 'submission_result', submission: record, exam: safeExam(exam) });
  res.json({
    ok: true,
    percentage: record.percentage,
    score: record.score,
    totalMarks: record.totalMarks,
    clean: record.clean,
  });
});

// --- Embeddable script for Moodle/self-hosted exam pages ---
// Usage: <script src="https://YOUR-SERVER/embed.js" data-exam-id="..." data-student-id="..." data-student-name="..."></script>
app.get('/embed.js', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  res.type('application/javascript').send(`(function(){
  var script = document.currentScript;
  if(!script) return;
  var examId = script.getAttribute('data-exam-id');
  var token = script.getAttribute('data-token') || '';
  var studentId = script.getAttribute('data-student-id') || ('anon-' + Math.random().toString(36).slice(2,8));
  var studentName = script.getAttribute('data-student-name') || studentId;
  var base = ${JSON.stringify(base)};
  if(!examId){ console.warn('[proctor] data-exam-id missing'); return; }
  function send(type, detail, severity){
    try {
      fetch(base + '/api/public/flags', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ examId:examId, token:token, studentId:studentId, studentName:studentName, type:type, detail:detail, severity:severity||'warning', source:'embed' })
      }).catch(function(){});
    } catch(e){}
  }
  function reg(){
    fetch(base + '/api/public/students/register', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ examId:examId, token:token, studentId:studentId, studentName:studentName })}).catch(function(){});
  }
  reg();
  send('session_started','Student opened embedded proctored exam page.','info');
  document.addEventListener('visibilitychange', function(){
    if(document.hidden){ send('tab_switch','Student left/switched away from the exam tab (embedded page).','danger'); }
    else { send('returned_to_tab','Student returned to the exam tab (embedded page).','warning'); }
  });
  window.addEventListener('blur', function(){ if(!document.hidden) send('window_blur','Exam window lost focus (embedded page).','warning'); });
  document.addEventListener('copy', function(e){ var t=(window.getSelection&&window.getSelection().toString())||''; send('copy','Copied '+(t.length?t.length+' chars':'content')+' on exam page.','warning'); });
  document.addEventListener('cut', function(){ send('cut','Cut content on exam page.','warning'); });
  document.addEventListener('paste', function(e){ var t=(e.clipboardData&&e.clipboardData.getData('text'))||''; send('paste','Pasted '+t.length+' chars on exam page.','danger'); });
  document.addEventListener('keydown', function(e){
    var k=e.key||'';
    if(k==='PrintScreen') send('screenshot','Pressed Print Screen (embedded page).','danger');
    var mac=navigator.platform.toUpperCase().indexOf('MAC')>=0;
    if(mac && e.metaKey && e.shiftKey && ['3','4','5'].indexOf(k)>=0) send('screenshot','Pressed macOS screenshot shortcut Cmd+Shift+'+k+'.','danger');
    if(!mac && e.metaKey && e.shiftKey && k.toLowerCase()==='s') send('screenshot','Pressed Win+Shift+S (snipping shortcut).','danger');
    if((e.ctrlKey||e.metaKey) && k.toLowerCase()==='p') send('print_attempt','Pressed print shortcut.','warning');
  });
  document.addEventListener('keyup', function(e){ if(e.key==='PrintScreen') send('screenshot','Print Screen key detected (embedded page).','danger'); });
  window.addEventListener('beforeunload', function(){ send('page_unload','Student closed/navigated away from embedded exam page.','danger'); });
  // Split-screen / resize detection
  var baseW = window.outerWidth || window.innerWidth || 0;
  var baseH = window.outerHeight || window.innerHeight || 0;
  var lastLayoutType = '';
  var lastLayoutAt = 0;
  function layoutCheck(){
    var w = window.outerWidth || window.innerWidth || 0;
    var h = window.outerHeight || window.innerHeight || 0;
    var sw = screen.availWidth || screen.width || 1;
    var sh = screen.availHeight || screen.height || 1;
    var wr = w / sw;
    var hr = h / sh;
    var type = '';
    var detail = '';
    if (wr <= 0.62 && hr >= 0.45) { type='split_screen'; detail='Exam window appears side-by-side (width '+w+'px of '+sw+'px, height '+h+'px).'; }
    else if (hr <= 0.58 && wr >= 0.55) { type='split_screen'; detail='Exam window appears stacked/split (height '+h+'px of '+sh+'px, width '+w+'px).'; }
    else if (baseW && baseH && (Math.abs(w-baseW)/baseW > 0.3 || Math.abs(h-baseH)/baseH > 0.3)) { type='window_resized'; detail='Exam window resized significantly from '+baseW+'x'+baseH+' to '+w+'x'+h+'.'; }
    var now = Date.now();
    if (type && type !== lastLayoutType && now - lastLayoutAt > 8000) {
      lastLayoutType = type; lastLayoutAt = now;
      send(type, detail, type==='split_screen'?'danger':'warning');
    } else if (!type) { lastLayoutType = ''; }
  }
  var resizeTimer = null;
  function onResize(){ clearTimeout(resizeTimer); resizeTimer = setTimeout(layoutCheck, 900); }
  window.addEventListener('resize', onResize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
  setInterval(function(){ fetch(base + '/api/public/students/heartbeat', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({examId:examId, token:token, studentId:studentId})}).catch(function(){}); }, 15000);
})();`);
});

// --- WebSocket (lecturer dashboard only) ---
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const auth = getAuth(req);
  if (!auth || auth.role !== 'lecturer') {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.role = 'lecturer';
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  const payload = {
    type: 'init',
    exams: [...exams.values()].map(safeExam).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    flags,
    students: [...students.values()],
    submissions: [...submissions.values()],
  };
  ws.send(JSON.stringify(payload));
});

// Fallback for direct browser hit to root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const os = require('os');

function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) urls.push(`http://${net.address}:${port}`);
    }
  }
  return urls;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Exam proctor prototype running at http://localhost:${PORT}`);
  console.log(`Lecturer login:       http://localhost:${PORT}/lecturer.html`);
  const lan = getLanUrls(PORT);
  if (lan.length) {
    console.log(`Share with students (same Wi-Fi):`);
    lan.forEach((u) => console.log(`  ${u}/exam.html?examId=YOUR_EXAM_ID`));
    console.log(`(Use the student link shown in the lecturer dashboard, but replace localhost with this IP.)`);
  }
  console.log(`Default password:     ${LECTURER_PASSWORD} (set LECTURER_PASSWORD to change)`);
});
