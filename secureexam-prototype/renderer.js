const $ = id => document.getElementById(id);
let rendered = false, lastEvents = '';

let watermarkSession = null;
let watermarkLayer = null;

function updateWatermark(state) {
    if (!watermarkLayer) {
        watermarkLayer = document.createElement("div");
        watermarkLayer.id = "exam-watermark";
        watermarkLayer.setAttribute("aria-hidden", "true");
        document.body.appendChild(watermarkLayer);
    }

    watermarkLayer.hidden = state.status !== "active";

    if (state.status === "active" &&
        watermarkSession !== state.deadline) {

        watermarkSession = state.deadline;

        const id = Array.from(
            crypto.getRandomValues(new Uint8Array(4))
        ).map(n => n.toString(16).padStart(2, "0"))
         .join("").toUpperCase();

        watermarkLayer.replaceChildren();

        for (let i = 0; i < 15; i++) {
            const mark = document.createElement("span");
            mark.textContent = "SECUREEXAM | " + id;
            watermarkLayer.appendChild(mark);
        }
    }
}

function render(state) {
  updateWatermark(state);
  if (!rendered) {
    state.questions.forEach((question, index) => {
      const field = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = `${index + 1}. ${question.text}`;
      field.append(legend);
      question.options.forEach((option, choice) => {
        const label = document.createElement('label');
        const radio = document.createElement('input');
        radio.type = 'radio'; radio.name = `q${index}`; radio.value = choice;
        radio.addEventListener('change', () => invoke(() => window.exam.answer(index, choice)));
        label.append(radio, document.createTextNode(option)); field.append(label);
      });
      $('questions').append(field);
    });
    rendered = true;
  }
  const active = state.status === 'active';
  $('mode').textContent = active ? 'SECURE EXAM MODE' : 'NORMAL MODE';
  $('mode').classList.toggle('active', active);
  $('timer').textContent = `${String(Math.floor(state.remaining / 60)).padStart(2,'0')}:${String(state.remaining % 60).padStart(2,'0')}`;
  $('fullscreen').textContent = state.fullscreen ? 'Active' : 'Inactive';
  $('kiosk').textContent = state.kiosk ? 'Active' : 'Inactive';
  $('signals').textContent = state.signals;
  $('progress').textContent = `${Object.keys(state.answers).length} / ${state.questions.length} answered`;
  $('start').hidden = active; $('start').textContent = state.status === 'ready' ? 'Start secure exam' : 'Start another demo';
  $('submit').hidden = !active; $('exit').hidden = !active;
  $('notice').textContent = active ? 'Exam active. Window activity is monitored. Submit or use Emergency exit to restore normal mode.' :
    state.status === 'submitted' ? `Exam submitted. Score: ${state.score}/${state.questions.length}. Review signals: ${state.signals}.` :
    state.status === 'aborted' ? 'Exam cancelled. Normal window mode restored.' :
    'Start the exam to request fullscreen kiosk mode. You can exit safely at any time.';
  document.querySelectorAll('fieldset').forEach((field, index) => {
    field.disabled = !active;
    field.querySelectorAll('input').forEach(radio => { radio.checked = state.answers[index] === Number(radio.value); });
  });
  const eventKey = JSON.stringify(state.events);
  if (eventKey !== lastEvents) {
    $('events').replaceChildren();
    if (!state.events.length) $('events').textContent = 'No events yet.';
    state.events.forEach(entry => {
      const div = document.createElement('div'); div.className = `event${entry.flagged ? ' flag' : ''}`;
      const time = document.createElement('time'); time.textContent = entry.time;
      div.append(time, document.createTextNode(`${entry.flagged ? 'REVIEW: ' : ''}${entry.message}`));
      $('events').append(div);
    });
    lastEvents = eventKey;
  }
}
async function invoke(action) {
  try { render(await action()); } catch (error) { $('notice').textContent = `Error: ${error.message}. You may close the app safely.`; }
}
$('start').onclick = () => invoke(window.exam.start);
$('submit').onclick = () => invoke(window.exam.submit);
$('exit').onclick = () => invoke(window.exam.exit);
window.exam.onState(render);
invoke(window.exam.get);
