const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('exam', {
  get: () => ipcRenderer.invoke('exam:get'),
  connect: (link) => ipcRenderer.invoke('exam:connect', link),
  start: (name, id) => ipcRenderer.invoke('exam:start', name, id),
  answer: (index, text) => ipcRenderer.invoke('exam:answer', index, text),
  submit: () => ipcRenderer.invoke('exam:submit'),
  exit: () => ipcRenderer.invoke('exam:exit'),
  onState: (callback) => ipcRenderer.on('exam:state', (_event, state) => callback(state)),
});
