const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('exam', {
  get: () => ipcRenderer.invoke('exam:get'),
  start: () => ipcRenderer.invoke('exam:start'),
  answer: (index, choice) => ipcRenderer.invoke('exam:answer', index, choice),
  submit: () => ipcRenderer.invoke('exam:submit'),
  exit: () => ipcRenderer.invoke('exam:exit'),
  onState: callback => ipcRenderer.on('exam:state', (_event, state) => callback(state))
});
