const $ = id => document.getElementById(id);
let renderedExamKey = '';
let watermarkSession = null;
let watermarkLayer = null;

// Dynamic per-session watermark (from Davies's kiosk prototype).
function updateWatermark(state) {
  if (!watermarkLayer) {
    watermarkLayer = document.createElement('div');
    watermarkLayer.id = 'exam-watermark';
    watermarkLayer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(watermarkLayer);
  }

  watermarkLayer.hidden = state.status !== 'active';

  if (state.status === 'active' && watermarkSession !== state.deadline) {
    watermarkSession = state.deadline;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(4)))
      .map(n => n.toString(16).padStart(2, '0'))
      .join('').toUpperCase();
    const label = `SECUREEXAM | ${state.studentId} | ${id}`;
    watermarkLayer.replaceChildren();
    for (let i = 0; i < 15; i++) {
      const mark = document.createElement('span');
      mark.textContent = label;
      watermarkLayer.appendChild(mark);
    }
  }
}

function renderQuestions(state) {
  const key = `${state.examId}|${(state.questions || []).join('|')}`;
  if (key === renderedExamKey) return;
  renderedExamKey = key;
  const container = $('questions');
  container.replaceChildren();
  (state.questions || []).forEach((question, index) => {
    const field = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = `${index + 1}. ${question}`;
    const input = document.createElement('textarea');
    input.placeholder = 'Type your answer here...';
    input.addEventListener('input', () => invoke(() => window.exam.answer(index, input.value)));
    field.append(legend, input);
    container.append(field);
  });
}

function fmtTime(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function render(state) {
  updateWatermark(state);
  renderQuestions(state);

  const active = state.status === 'active';
  const loaded = !!state.exam;
  $('mode').textContent = active ? 'SECURE EXAM MODE' : 'NORMAL MODE';
  $('mode').classList.toggle('active', active);
  $('timer').textContent = fmtTime(state.remaining);
  $('timerBig').textContent = fmtTime(state.remaining);
  $('fullscreen').textContent = state.fullscreen ? 'Active' : 'Inactive';
  $('kiosk').textContent = state.kiosk ? 'Active' : 'Inactive';
  $('signals').textContent = state.signals || 0;
  $('progress').textContent = `${Object.keys(state.answers || {}).filter(i => (state.answers[i] || '').trim()).length} / ${(state.questions || []).length} answered`;

  $('examTitle').textContent = loaded ? state.exam.name : 'Paste your student link to begin';
  $('introText').textContent = loaded
    ? 'Your answers and activity are sent to the lecturer dashboard for this exam.'
    : 'Use the unique link your lecturer gave you. Your answers and activity go to the same lecturer dashboard as the browser exam.';

  if (!active) {
    $('linkInput').readOnly = false;
    $('load').disabled = false;
    $('nameInput').readOnly = !!(state.studentId && state.studentName);
    $('idInput').readOnly = !!(state.studentId && state.studentName);
    $('linkInput').value = state.link || $('linkInput').value;
    $('nameInput').value = state.studentName || $('nameInput').value;
    $('idInput').value = state.studentId || $('idInput').value;
  } else {
    $('linkInput').readOnly = true;
    $('load').disabled = true;
    $('nameInput').readOnly = true;
    $('idInput').readOnly = true;
  }

  $('start').hidden = active || !loaded;
  $('submit').hidden = !active;
  $('exit').hidden = !active;
  $('start').textContent = state.status === 'ready' || active ? 'Start secure exam' : 'Start another demo';

  $('notice').textContent = state.serverError
    ? `Error: ${state.serverError}`
    : active
      ? 'Exam active. Window activity is monitored and reported to your lecturer. Submit or use Emergency exit to restore normal mode.'
      : state.status === 'submitted'
        ? (state.percentage != null
          ? `Exam submitted. Score: ${state.score}/${state.totalMarks} (${state.percentage}%). Review signals: ${state.signals}.`
          : `Exam submitted. Review signals: ${state.signals}.`)
        : state.status === 'aborted'
          ? 'Exam cancelled. Normal window mode restored.'
          : loaded
            ? 'Exam loaded. Enter your name and student ID, then start the secure exam.'
            : 'Load your student link, enter your name and ID, then start the secure exam.';
  $('notice').classList.toggle('error', !!state.serverError);

  document.querySelectorAll('#questions fieldset').forEach((field, index) => {
    field.disabled = !active;
    const input = field.querySelector('textarea');
    if (input && document.activeElement !== input) input.value = (state.answers && state.answers[index]) || '';
  });
}

async function invoke(action) {
  try { render(await action()); }
  catch (error) { $('notice').textContent = `Error: ${error.message}. You may close the app safely.`; $('notice').classList.add('error'); }
}

$('load').onclick = () => {
  $('linkError').textContent = '';
  invoke(() => window.exam.connect($('linkInput').value));
};
$('start').onclick = () => invoke(() => window.exam.start($('nameInput').value, $('idInput').value));
$('submit').onclick = () => invoke(window.exam.submit);
$('exit').onclick = () => invoke(window.exam.exit);
window.exam.onState(render);
invoke(window.exam.get);
