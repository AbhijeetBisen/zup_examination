const { app, BrowserWindow, globalShortcut, ipcMain, session } = require('electron');
const path = require('path');
const axios = require('axios');
const { BACKEND_URL, APP_URL } = require('./config');

let mainWindow;
let isExamActive = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,
      preload: path.join(__dirname, 'preload-ui.js'),
      sandbox: true
    }
  });

  mainWindow.loadFile('index.html');

  // Prevent opening unwanted windows
  mainWindow.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  // Detect blur for cheating when exam is active
  mainWindow.on('blur', async () => {
    if (isExamActive) {
      mainWindow.webContents.send('trigger-cheat', 'blur_event');
    }
  });

  mainWindow.on('close', (e) => {
    if (isExamActive && !app.isQuiting) {
      e.preventDefault(); // Don't allow closing while exam is active
    }
  });
}

app.whenReady().then(() => {
  // Restrict permissions to media (camera/mic) and fullscreen from approved origins
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    const isApprovedOrigin = url.startsWith(APP_URL) || url.startsWith('http://localhost:5173') || url.startsWith('http://127.0.0.1:5173');
    
    if (isApprovedOrigin && ['media', 'fullscreen'].includes(permission)) {
      return callback(true);
    }
    callback(false);
  });
  
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    const url = webContents.getURL();
    const isApprovedOrigin = url.startsWith(APP_URL) || url.startsWith('http://localhost:5173') || url.startsWith('http://127.0.0.1:5173');
    return isApprovedOrigin && ['media', 'fullscreen'].includes(permission);
  });

  createWindow();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

// Received when webview starts exam
ipcMain.on('start-exam', (event) => {
  isExamActive = true;
  mainWindow.setKiosk(true); // Enter fullscreen lockdown
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  
  // Notify shell UI to change toolbar to secure lockdown mode
  mainWindow.webContents.send('exam-started');

  // Register strict shortcuts only during exam
  globalShortcut.register('Alt+Tab', () => {
    if (isExamActive) {
      mainWindow.webContents.send('trigger-cheat', 'alt_tab_event');
    }
  });
  globalShortcut.register('CommandOrControl+C', () => {
    if (isExamActive) mainWindow.webContents.send('trigger-cheat', 'copy_paste_event');
  });
  globalShortcut.register('CommandOrControl+V', () => {
    if (isExamActive) mainWindow.webContents.send('trigger-cheat', 'copy_paste_event');
  });
  globalShortcut.register('Escape', () => {
    if (isExamActive) mainWindow.webContents.send('trigger-cheat', 'escape_event');
  });
});

// Received when webview ends exam
ipcMain.on('end-exam', (event) => {
  isExamActive = false;
  mainWindow.setKiosk(false);
  mainWindow.setAlwaysOnTop(false);
  globalShortcut.unregisterAll();
  
  // Notify shell UI to restore normal mode
  mainWindow.webContents.send('exam-ended');
});

// Send cheating violation alert to backend
ipcMain.on('student-info-reply', async (event, data) => {
  if (!isExamActive || !data) return;
  try {
    const { name, reason } = data;
    let message = 'User attempted to cheat.';
    if (reason === 'blur_event') message = 'User clicked outside the examination browser or switched windows.';
    if (reason === 'copy_paste_event') message = 'User attempted to Copy/Paste content.';
    if (reason === 'escape_event') message = 'User attempted to escape full screen.';
    if (reason === 'alt_tab_event') message = 'User attempted to use Alt+Tab to switch apps.';

    await axios.post(`${BACKEND_URL}/api/cheat`, {
      name: name || 'Unknown Student',
      message: message
    });
  } catch (err) {
    console.error('Failed to send cheating alert:', err.message);
  }
});
