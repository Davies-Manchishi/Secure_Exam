const { app, BrowserWindow, ipcMain, Menu, screen } = require('electron');
const path = require('node:path');
const questions = require('./questions.json');
const DURATION = 300;
let win, ticker;
let state = { status: 'ready', deadline: 0, answers: {}, events: [], signals: 0, score: null };

function snapshot() {
  return { ...state, remaining: state.status === 'ready' ? DURATION :
    state.status === 'active' ? Math.max(0, Math.ceil((state.deadline - Date.now()) / 1000)) : 0,
    fullscreen: !!win && !win.isDestroyed() && win.isFullScreen(),
    kiosk: !!win && !win.isDestroyed() && win.isKiosk(),
    questions: questions.map(({ text, options }) => ({ text, options })) };
}
function publish() {
  if (win && !win.isDestroyed()) win.webContents.send('exam:state', snapshot());
}
function log(message, flagged = false) {
  state.events.unshift({ time: new Date().toLocaleTimeString(), message, flagged });
  if (flagged) state.signals++;
  console.log(`[${state.events[0].time}] ${flagged ? 'REVIEW' : 'INFO'}: ${message}`);
  publish();
}
function signal(message) {
  if (state.status === 'active') log(message, true);
}
function unlock() {
  win.setKiosk(false);
  win.setFullScreen(false);
  win.setResizable(true);
  win.setMinimizable(true);
  win.setMaximizable(true);
}
function finish(reason, aborted = false) {
  if (state.status !== 'active') return;
  state.status = aborted ? 'aborted' : 'submitted';
  state.score = aborted ? null : questions.reduce((total, q, i) => total + Number(state.answers[i] === q.correct), 0);
  clearInterval(ticker);
  unlock();
  log(reason);
}
function start() {
  if (state.status === 'active') return;
  state = { status: 'active', deadline: Date.now() + DURATION * 1000, answers: {}, events: [], signals: 0, score: null };
  win.setResizable(true);
  win.setMinimizable(false); // Not enforced on Linux.
  win.setMaximizable(true);
  win.setKiosk(true);
  win.setFullScreen(true);
  log('Exam started. Kiosk mode requested.');
  ticker = setInterval(() => {
    if (Date.now() >= state.deadline) finish('Time expired. Exam submitted automatically.');
    else publish();
  }, 500);
}
function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width, height,
    frame: false,
    show: false,
    resizable: true,
    title: 'SecureExam | Local demonstration', autoHideMenuBar: true,
    backgroundColor: '#eef2f7',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, devTools: false }
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('blur', () => signal('Exam window lost focus.'));
  win.on('focus', () => { if (state.status === 'active') log('Exam window regained focus.'); });
  win.on('minimize', () => signal('Window minimized.'));
  win.on('leave-full-screen', () => signal('Fullscreen mode exited.'));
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
}
// Only the local exam window may call these narrowly scoped handlers.
function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Unauthorized request');
    callback(...args);
    return snapshot();
  });
}
handle('exam:get', () => {});
handle('exam:start', start);
handle('exam:answer', (index, choice) => {
  if (state.status !== 'active') return;
  if (Date.now() >= state.deadline) return finish('Time expired. Exam submitted automatically.');
  if (Number.isInteger(index) && index >= 0 && index < questions.length &&
      Number.isInteger(choice) && choice >= 0 && choice < questions[index].options.length) state.answers[index] = choice;
});
handle('exam:submit', () => finish('Exam submitted. Normal window mode restored.'));
handle('exam:exit', () => finish('Emergency exit used. Exam cancelled.', true));
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
