const { contextBridge, ipcRenderer } = require('electron');

// Expose safe shell navigation and control functions to index.html UI
contextBridge.exposeInMainWorld('shellAPI', {
  sendEndExam: () => ipcRenderer.send('end-exam'),
  onExamStarted: (callback) => ipcRenderer.on('exam-started', () => callback()),
  onExamEnded: (callback) => ipcRenderer.on('exam-ended', () => callback()),
  onTriggerCheat: (callback) => ipcRenderer.on('trigger-cheat', (_, reason) => callback(reason))
});
