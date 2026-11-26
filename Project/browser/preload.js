const { contextBridge, ipcRenderer } = require('electron');

// Listener for cheat info requests from the shell
ipcRenderer.on('request-student-info', (event, reason) => {
  let email = '';
  try {
    email = localStorage.getItem('auth_email') || '';
  } catch (e) {
    // ignore
  }
  let name = email ? email.split('@')[0] : 'Unknown Student';
  
  ipcRenderer.send('student-info-reply', {
    name,
    reason
  });
});

contextBridge.exposeInMainWorld('electronAPI', {
  startExam: () => ipcRenderer.send('start-exam'),
  endExam: () => ipcRenderer.send('end-exam'),
  terminateExam: () => ipcRenderer.send('end-exam')
});
