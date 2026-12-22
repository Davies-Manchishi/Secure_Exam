# SecureExam — unified exam proctor prototype

One server, one **lecturer-only** dashboard, and **two student clients** that both report into the same live feed, results table and grading:

| Student client | Best for | What it gives |
|---|---|---|
| **Browser link** (`/exam.html?examId=...&token=...`) | Remote students, no install | Copy/paste, tab switch, focus loss, split screen, screenshot shortcuts, dynamic watermark, optional fullscreen and timer |
| **Kiosk desktop client** (`secureexam-prototype/`, Electron) | Exam labs / installed laptops | Fullscreen kiosk request, dynamic watermark, focus/minimize/fullscreen-exit review signals, emergency exit |

Both clients use the **same unique student link and token**, the same exam questions, the same time limit, and the same answer keys. The dashboard's **Submissions & results** table shows a **Client** column (`web` or `kiosk`) alongside score, percentage, completion, flag count and Clean/Flagged status.

It also supports external exams (Moodle or Google Forms) via a monitored wrapper link or the `/embed.js` snippet. Only the lecturer (logged in) can see the dashboard/feed.

## What it detects (working)

- **Tab switch / left exam page**: page becomes hidden (`visibilitychange`) and return time.
- **Window/app focus loss**: `blur`/focus signals.
- **Copy / Cut / Paste**: clipboard events (target, size, paste preview).
- **Screenshot/print shortcuts**: Print Screen, macOS `Cmd+Shift+3/4/5`, Windows `Win+Shift+S`, `Ctrl/Cmd+P`.
- **Other signals**: right-click context menu, page close/navigation attempt, split screen/window resize, fullscreen exit, session start/submission.
- **Kiosk client signals**: lost focus, minimized, left fullscreen, emergency exit.
- **Deterrent**: dynamic per-session watermark (`SECUREEXAM | student ID | session code`) on both clients while the exam is active.

Events are sent to the server and pushed live to the lecturer dashboard (WebSocket). Events are scoped by `examId` and student.

## Create an exam on this platform (full copy/paste tracking)

You don’t have to use Google Forms or Moodle. In the lecturer dashboard:

1. Create an exam, choose **Hosted on this prototype page**, and leave **External exam URL** empty.
2. Enter the questions in **Questions for hosted exam**, one question per line. Add marks in the line if you want, e.g. `1. Explain RAM vs ROM. (5 marks)`.
3. (Optional) Enter **Answer keys**, one per question, using `|` to separate accepted keywords, e.g. `volatile|primary`. Leave blank to mark manually later.
4. (Optional) Enter a **Time limit in minutes** — the browser exam and the kiosk client both count down and auto-submit when it expires (kiosk defaults to 5 minutes if blank).
5. Generate a student link for each student.
6. Students either open that link in the browser, or paste it into the **SecureExam kiosk client** (`secureexam-prototype/`), enter name/ID, start, answer and submit.

Because the exam runs on your own page, copy/cut/paste, tab switches, focus loss, screenshot/print shortcuts, and split-screen/resize are all detectable.

### Stored answers, marks and percentage

Submitting answers stores them on the server and auto-marks them against the answer keys you entered. Marks are parsed from `(N marks)` in the question line (default 1 mark per question). A question is awarded full marks when the answer contains any accepted keyword; unkeyed questions show “Not graded”. The lecturer dashboard has a **Submissions & results** table with score, percentage, completion, flag count and a **Clean / Flagged** status — use the filters to see only students with no violation flags. “Clean” excludes benign informational events (session start, submission, returning to the tab) and counts only real violations such as tab switch, focus loss, split screen, copy/paste, screenshot, print and page leave.

Answer keys are never sent to the student page — grading happens on the server. Stored answers and results are in-memory and are lost when the server restarts (so regenerate links after a code change).

## Cross-site exams (Moodle / Google Forms) — what is possible

Browser security prevents a normal web page from monitoring what happens inside a different site (Moodle/Google). This prototype provides 3 modes:

1. **Hosted exam page (full detection)** — the exam runs on `/exam.html?examId=...` and all detections work on that page.
2. **External exam wrapper link (works for Moodle/Google Forms without control of the site)** — lecturer pastes the exam URL when creating the exam. The student opens the proctored wrapper link; the wrapper shows an "Open exam" button to the external site and tracks leaving/returning to the wrapper tab, focus loss, and shortcut/clipboard events on the wrapper page. *It cannot see inside the Google/Moodle page itself.*
3. **Embed snippet (best for Moodle/self-hosted pages you control)** — include `/embed.js` on the exam page; it reports tab/clipboard/screenshot-shortcut events into the same dashboard:

```html
<script src="https://YOUR-SERVER/embed.js"
  data-exam-id="EXAM_ID"
  data-student-id="STUDENT_ID"
  data-student-name="STUDENT_NAME"></script>
```

For real cross-site/OS-level coverage, use a browser extension or a lockdown/proctored browser/desktop app (with clear policy/consent).

### Why copy/paste from Google Forms is not tracked

The `copy`/`paste` events fire on the page where the keystroke happens. If the student copies inside the Google Form tab (or from another app), the proctor wrapper page never receives that event, so it cannot flag it. Copy/paste **on the wrapper page itself** is flagged. To track copy/paste inside the actual exam, host the exam on a page you control with `/embed.js` (Moodle/self-hosted), use the hosted demo exam page, or use a browser extension/lockdown browser.

### Split screen

The student page and `embed.js` now flag major window resizes and layouts consistent with side-by-side or stacked split-screen (the flag detail includes pixel dimensions). Browsers cannot prove split-screen versus a manually resized window, so treat it as a signal, not proof. Leaving the wrapper tab still fires `tab_switch`, and moving focus to the other tab/window fires `window_blur`.

## Privacy / access

- Lecturer dashboard requires login (`/lecturer.html`). Flag feed/WebSocket is lecturer-only.
- Default prototype password: `lecturer123` (change with `LECTURER_PASSWORD` env var).
- Prototype only: no real user management, no DB persistence, no HTTPS enforcement, no answer storage.

## Run

```bash
npm install
npm start
```

`npm start` now uses Node's built-in `--watch` mode: the server restarts automatically when `server.js` changes. If your Node version does not support `--watch`, run `npm run start:plain` instead. Browser pages (`public/*.html`) do not need a restart — hard-refresh the browser to pick up changes.

Open:
- Lecturer dashboard/login: http://localhost:3000/lecturer.html
- Demo student page: http://localhost:3000/exam.html

## Safer remote setup (recommended)

`localhost` only works on your own PC. For remote students, use a public **HTTPS** URL and keep the lecturer dashboard protected.

1. Run the app bound to localhost only, behind a reverse proxy that handles TLS:
   ```bash
   cd "/home/mapalo/Documents/Default Project"
   PUBLIC_BASE_URL=https://exam.yourdomain.com LECTURER_PASSWORD='a-strong-unique-password' npm start
   ```
   Or use the helper script (it changes to the correct folder for you):
   ```bash
   "/home/mapalo/Documents/Default Project/start-safe.sh" https://exam.yourdomain.com 'a-strong-unique-password'
   ```
2. Put Caddy (or Nginx + Let's Encrypt) in front of it. Example `deploy/Caddyfile`:
   ```caddyfile
   exam.yourdomain.com {
       encode gzip
       header {
           X-Content-Type-Options nosniff
           Referrer-Policy strict-origin-when-cross-origin
           X-Frame-Options SAMEORIGIN
           -Server
       }
       reverse_proxy 127.0.0.1:3000
   }
   ```
   Run with `caddy run --config deploy/Caddyfile`. Caddy obtains a free HTTPS certificate automatically.
3. Open `https://exam.yourdomain.com/lecturer.html`, log in, create the exam.
4. For **each student**, click **Issue a student link** and send that student only their own unique link. You don’t need to type a student ID/name — the student enters their own name and ID when they open the link. The link still contains a unique token, so editing the URL/ID to impersonate another student is rejected by the server.
5. Keep `PUBLIC_BASE_URL` set to your HTTPS domain so generated links and cookies are secure.

Temporary tunnel for development only:
```bash
npm start
# another terminal:
npx cloudflared tunnel --url http://localhost:3000
```
Restart with `PUBLIC_BASE_URL=<tunnel-url> LECTURER_PASSWORD='...' npm start`. Do not rely on a temporary tunnel for a real exam.

## Quick test

1. Open `/lecturer.html` and log in (password `lecturer123`).
2. Create an exam session (optionally paste a Moodle/Google Forms URL) and copy the generated student link.
3. Open the student link, enter student name/ID, start the session.
4. Switch tabs, copy/paste, or press a screenshot shortcut.
5. See flagged events appear live on the lecturer dashboard for that exam.

## Files

- `server.js` — Express + WebSocket server, auth, exam sessions, flag ingestion, embed script
- `public/index.html` — landing page
- `public/lecturer.html` — lecturer login + exam creation + live dashboard (lecturer-only)
- `public/exam.html` — student proctored exam/wrapper page
- `README.md`
