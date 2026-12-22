# SecureExam — local Electron demo

Requirements: Ubuntu desktop, Node.js 22 or newer recommended, npm, internet for initial dependency installation.

```bash
npm install --save-dev electron
npm run check
npm start
```

Run as your normal desktop user (not root). Click Start secure exam, answer questions, try Alt+Tab and return, then submit. Emergency exit: click the visible button, press Ctrl+Shift+Q while the app is focused, or close the app. Timer auto-submits after five minutes. Ctrl+C in the launch terminal stops the process.

The application uses a local HTML UI, a restricted preload bridge, and a main-process timer, scoring and activity log. Kiosk/fullscreen are window-manager requests; Linux minimizable/maximizable properties are not enforced by Electron. Desktop shortcuts, other apps, system controls and secondary devices are not blocked. Focus loss is a review signal only. Events and answers are in memory, not persisted; closing the app loses the session. No backend or actual exam authentication. Do not use this as a production lockdown browser.

Files: main.js (native window and exam state), preload.js (IPC bridge), index.html (UI), renderer.js (UI behavior), style.css (layout), questions.json (five demo questions). Edit DURATION in main.js to change the countdown.
