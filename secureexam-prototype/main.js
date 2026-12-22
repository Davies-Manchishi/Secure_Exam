const { app, BrowserWindow, ipcMain, Menu, screen } = require('electron');
const path = require('node:path');

const DURATION_FALLBACK = 300; // 5 minutes when the exam has no time limit
let win, ticker;

let state = {
  status: 'ready', // ready | active | submitted | aborted
  link: '',
  base: '',
  examId: '',
  token: '',
  studentName: '',
  studentId: '',
  exam: null,
  answers: {},
  signals: 0,
  score: null,
  totalMarks: null,
  percentage: null,
  clean: null,
  remaining: DURATION_FALLBACK,
  deadline: 0,
  connected: false,
  serverError: '',
};

function snapshot() {
  return {
    ...state,
    questions: state.exam ? (state.exam.questions || []) : [],
    remaining: state.status === 'ready'
      ? (state.exam && state.exam.durationMinutes ? state.exam.durationMinutes * 60 : DURATION_FALLBACK)
      : state.status === 'active' ? Math.max(0, Math.ceil((state.deadline - Date.now()) / 1000)) : 0,
    fullscreen: !!win && !win.isDestroyed() && win.isFullScreen(),
    kiosk: !!win && !win.isDestroyed() && win.isKiosk(),
  };
}

function publish() {
  if (win && !win.isDestroyed()) win.webContents.send('exam:state', snapshot());
}

function log(message, flagged = false) {
  if (flagged) state.signals++;
  publish();
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error('Server returned ' + res.status);
  return res.json().catch(() => ({}));
}

async function sendFlag(type, detail, severity, force = false) {
  if ((state.status !== 'active' && !force) || !state.base) return;
  try {
    await postJson(`${state.base}/api/public/flags`, {
      examId: state.examId,
      token: state.token,
      studentId: state.studentId,
      studentName: state.studentName,
      type,
      detail,
      severity: severity || 'warning',
      source: 'kiosk',
    });
  } catch (e) {
    // Offline best-effort: the exam continues locally.
  }
}

function signal(type, message, severity = 'danger') {
  if (state.status !== 'active') return;
  log(message, true);
  sendFlag(type, message, severity);
}

function parseLink(link) {
  const url = new URL(String(link || '').trim());
  const examId = url.searchParams.get('examId');
  const token = url.searchParams.get('token') || '';
  if (!examId) throw new Error('That link has no examId. Paste the full student link from your lecturer.');
  return { base: url.origin, examId, token };
}

async function connect(link) {
  const parsed = parseLink(link);
  const url = `${parsed.base}/api/public/exams/${encodeURIComponent(parsed.examId)}` +
    (parsed.token ? `?token=${encodeURIComponent(parsed.token)}` : '');
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) {
    throw new Error(res.status === 403
      ? 'Invalid or expired student link. Ask your lecturer for a new one.'
      : 'Exam not found on that server.');
  }
  const data = await res.json();
  state = {
    ...state,
    status: 'ready',
    link: String(link).trim(),
    base: parsed.base,
    examId: parsed.examId,
    token: parsed.token,
    exam: data.exam,
    studentId: (data.student && data.student.studentId) || '',
    studentName: (data.student && data.student.studentName) || '',
    answers: {},
    signals: 0,
    score: null,
    totalMarks: null,
    percentage: null,
    clean: null,
    connected: true,
    serverError: '',
  };
  return snapshot();
}

function unlock() {
  if (!win || win.isDestroyed()) return;
  win.setKiosk(false);
  win.setFullScreen(false);
  win.setResizable(true);
  win.setMinimizable(true);
  win.setMaximizable(true);
}

function start(name, id) {
  if (state.status === 'active') return snapshot();
  if (!state.exam) throw new Error('Load your student link first.');
  const studentName = String(name || state.studentName || '').trim();
  const studentId = String(id || state.studentId || '').trim();
  if (!studentName || !studentId) throw new Error('Enter your name and student ID.');
  const mins = Number(state.exam.durationMinutes) || 0;
  const duration = mins > 0 ? mins * 60 : DURATION_FALLBACK;

  state = {
    ...state,
    status: 'active',
    studentName,
    studentId,
    answers: {},
    signals: 0,
    score: null,
    totalMarks: null,
    percentage: null,
    clean: null,
    deadline: Date.now() + duration * 1000,
    remaining: duration,
  };

  win.setResizable(true);
  win.setMinimizable(false); // Not enforced on Linux.
  win.setMaximizable(true);
  win.setKiosk(true);
  win.setFullScreen(true);

  postJson(`${state.base}/api/public/students/register`, {
    examId: state.examId, token: state.token, studentId, studentName,
  }).catch(() => {});
  sendFlag('kiosk_started', 'Student started the SecureExam kiosk client.', 'info');
  log('Exam started in kiosk mode.');

  ticker = setInterval(() => {
    if (state.status !== 'active') return;
    if (Date.now() >= state.deadline) { finish('Time expired. Answers submitted automatically.'); return; }
    publish();
  }, 500);
  return snapshot();
}

function finish(reason, aborted = false) {
  if (state.status !== 'active') return snapshot();
  clearInterval(ticker);
  state.status = aborted ? 'aborted' : 'submitted';
  unlock();

  if (aborted) {
    log(reason, true);
    sendFlag('kiosk_emergency_exit', 'Student used emergency exit; exam cancelled.', 'danger', true);
    return snapshot();
  }

  const questions = (state.exam && state.exam.questions) || [];
  const answers = questions.map((_, i) => state.answers[i] || '');
  const answered = answers.filter((a) => a.trim()).length;
  log(reason);
  postJson(`${state.base}/api/public/submissions`, {
    examId: state.examId,
    token: state.token,
    studentId: state.studentId,
    studentName: state.studentName,
    source: 'kiosk',
    answers,
  }).then((data) => {
    state.score = data.score ?? null;
    state.totalMarks = data.totalMarks ?? null;
    state.percentage = data.percentage ?? null;
    state.clean = data.clean ?? null;
    publish();
  }).catch(() => {
    state.serverError = 'Answers could not be sent to the lecturer server.';
    publish();
  });
  sendFlag('submission', `Student submitted kiosk exam answers (${answered} answered).`, 'info', true);
  return snapshot();
}

function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width, height,
    frame: false,
    show: false,
    resizable: true,
    title: 'SecureExam | Kiosk client',
    autoHideMenuBar: true,
    backgroundColor: '#eef2f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  win.on('blur', () => signal('kiosk_blur', 'Exam window lost focus.', 'danger'));
  win.on('focus', () => { if (state.status === 'active') log('Exam window regained focus.'); });
  win.on('minimize', () => signal('kiosk_minimize', 'Exam window was minimized.', 'danger'));
  win.on('leave-full-screen', () => signal('kiosk_fullscreen_exit', 'Fullscreen mode exited.', 'danger'));
  win.on('enter-full-screen', publish);
  win.on('resize', publish);

  win.once('ready-to-show', () => {
    win.show();
    win.setFullScreen(true);
    win.setKiosk(true);
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'q') {
      event.preventDefault();
      if (state.status === 'active') finish('Emergency exit used. Exam cancelled.', true);
      else win.close();
    }
  });
  win.on('closed', () => { clearInterval(ticker); win = null; });
  win.loadFile('index.html');

  // Optional: launch with the student link as an argument, e.g. electron . "https://.../exam.html?examId=...&token=..."
  const argLink = process.argv.slice(2).find((a) => a.startsWith('http'));
  if (argLink) connect(argLink).then(publish).catch((e) => { state.serverError = e.message; publish(); });
}

// Only the local exam window may call these narrowly scoped handlers.
function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Unauthorized request');
    }
    callback(...args);
    return snapshot();
  });
}
handle('exam:get', () => {});
handle('exam:connect', (link) => connect(link));
handle('exam:start', (name, id) => start(name, id));
handle('exam:answer', (index, text) => {
  if (state.status !== 'active') return;
  if (Date.now() >= state.deadline) { finish('Time expired. Answers submitted automatically.'); return; }
  if (Number.isInteger(index) && index >= 0 && index < ((state.exam && state.exam.questions) || []).length) {
    state.answers[index] = String(text == null ? '' : text).slice(0, 5000);
  }
});
handle('exam:submit', () => finish('Exam submitted. Normal window mode restored.'));
handle('exam:exit', () => finish('Emergency exit used. Exam cancelled.', true));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
