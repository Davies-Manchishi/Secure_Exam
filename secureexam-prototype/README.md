# SecureExam — kiosk client (connected to the web proctor server)

This is the desktop kiosk client. It is **not a separate demo anymore** — it talks to the same
server and lecturer dashboard as the browser exam page (`public/exam.html`).

## What it shares with the web app

- **One server:** `server.js` (run from the repository root).
- **One lecturer dashboard:** `/lecturer.html` — flags from both browser students and kiosk
  students appear in the same live feed.
- **One set of exam questions, time limit and answer keys:** created on the lecturer dashboard.
- **One results table:** answers submitted from the kiosk client are stored and graded by the
  server, with score, percentage, completion, flag count and Clean/Flagged status. The **Client**
  column shows `kiosk` or `web`.

## What the kiosk client adds

- Fullscreen/kiosk window request and emergency exit (`Ctrl + Shift + Q`).
- Dynamic watermark overlay showing the student ID and a random per-session code while the exam
  is active (deterrent against screenshots).
- Window-level review signals sent live to the lecturer: lost focus, minimized, left fullscreen,
  emergency exit. These are review signals, not proof of cheating.
- No activity log is displayed to the student.

## Run it

1. Start the server from the repository root (see root `README.md`).
2. On the lecturer dashboard, create a hosted exam (with questions, answer keys and optional time
   limit) and click **Generate student link**.
3. Give that exact link to the student.
4. On the student's Ubuntu desktop, install and run the kiosk client from this folder:
   ```bash
   npm install --save-dev electron
   npm run check
   npm start
   ```
   (You can also pass the link directly: `npm start -- "https://.../exam.html?examId=...&token=..."`)
5. The student pastes their unique link, enters their name and ID, and clicks **Start secure exam**.

Requirements: Ubuntu desktop, Node.js 22+ recommended, npm, and internet access to the server URL.
Run as a normal desktop user (not root).

## Limits

Kiosk/fullscreen are window-manager requests; Linux minimizable/maximizable properties are not
enforced by Electron. OS-level shortcuts, other apps, system controls and secondary devices are
not blocked. Answers and flags are in memory on the server and are lost when it restarts.
Do not treat this as a production lockdown browser.
