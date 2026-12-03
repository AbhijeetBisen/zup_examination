const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

test('Electron 1: config.js defaults BACKEND_URL to port 5000 and APP_URL', () => {
  const config = require('../config');
  assert.strictEqual(config.BACKEND_URL, 'http://127.0.0.1:5000');
  assert.strictEqual(config.APP_URL, 'http://localhost:5173');
});

test('Electron 2: index.html does not enable allowpopups on webview', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.ok(!html.includes('allowpopups'), 'webview must not have allowpopups attribute');
});

test('Electron 3: preload.js and preload-ui.js expose only expected contextBridge APIs', () => {
  const exposed = {};
  const ipcListeners = {};
  const sentIpc = [];

  const mockElectron = {
    contextBridge: {
      exposeInMainWorld: (key, api) => {
        exposed[key] = api;
      }
    },
    ipcRenderer: {
      on: (channel, cb) => {
        ipcListeners[channel] = cb;
      },
      send: (channel, data) => {
        sentIpc.push({ channel, data });
      }
    }
  };

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    return origLoad.apply(this, arguments);
  };

  try {
    delete require.cache[require.resolve('../preload')];
    delete require.cache[require.resolve('../preload-ui')];
    require('../preload');
    require('../preload-ui');

    assert.ok(exposed.electronAPI, 'electronAPI should be exposed');
    assert.deepStrictEqual(Object.keys(exposed.electronAPI).sort(), ['endExam', 'startExam', 'terminateExam']);

    assert.ok(exposed.shellAPI, 'shellAPI should be exposed');
    assert.deepStrictEqual(Object.keys(exposed.shellAPI).sort(), ['onExamEnded', 'onExamStarted', 'onTriggerCheat', 'sendEndExam']);

    exposed.electronAPI.startExam();
    assert.strictEqual(sentIpc[0].channel, 'start-exam');
  } finally {
    Module._load = origLoad;
  }
});

test('Electron 4: main.js enforces contextIsolation, disables nodeIntegration, restricts permissions, and wires exam lifecycle', async () => {
  let createdWinOptions = null;
  let windowOpenHandler = null;
  let permReqHandler = null;
  let permCheckHandler = null;
  const ipcHandlers = {};
  const registeredShortcuts = [];
  let unregisteredAll = false;
  const sentToRenderer = [];
  let kioskState = false;
  let alwaysOnTopState = false;

  const mockWindow = {
    loadFile: () => {},
    on: () => {},
    setKiosk: (val) => { kioskState = val; },
    setAlwaysOnTop: (val) => { alwaysOnTopState = val; },
    webContents: {
      setWindowOpenHandler: (fn) => { windowOpenHandler = fn; },
      send: (ch, payload) => { sentToRenderer.push({ ch, payload }); }
    }
  };

  function MockBrowserWindow(opts) {
    createdWinOptions = opts;
    return mockWindow;
  }

  const mockElectron = {
    app: {
      whenReady: () => Promise.resolve(),
      on: () => {},
      isQuiting: false
    },
    BrowserWindow: MockBrowserWindow,
    globalShortcut: {
      register: (shortcut) => { registeredShortcuts.push(shortcut); },
      unregisterAll: () => { unregisteredAll = true; }
    },
    ipcMain: {
      on: (ch, fn) => { ipcHandlers[ch] = fn; }
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler: (fn) => { permReqHandler = fn; },
        setPermissionCheckHandler: (fn) => { permCheckHandler = fn; }
      }
    }
  };

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    return origLoad.apply(this, arguments);
  };

  try {
    delete require.cache[require.resolve('../main')];
    require('../main');
    await new Promise((r) => setTimeout(r, 10));

    // Verify BrowserWindow security flags
    assert.strictEqual(createdWinOptions.webPreferences.nodeIntegration, false);
    assert.strictEqual(createdWinOptions.webPreferences.contextIsolation, true);
    assert.strictEqual(createdWinOptions.webPreferences.sandbox, true);
    assert.ok(createdWinOptions.webPreferences.preload.endsWith('preload-ui.js'));

    // Verify popups are denied
    assert.deepStrictEqual(windowOpenHandler(), { action: 'deny' });

    // Verify permission restriction
    let allowedLocalMedia = false;
    permReqHandler({ getURL: () => 'http://localhost:5173/student' }, 'media', (res) => { allowedLocalMedia = res; });
    assert.strictEqual(allowedLocalMedia, true);

    let allowedEvilOrigin = true;
    permReqHandler({ getURL: () => 'https://evil.example' }, 'media', (res) => { allowedEvilOrigin = res; });
    assert.strictEqual(allowedEvilOrigin, false);

    let allowedGeolocation = true;
    permReqHandler({ getURL: () => 'http://localhost:5173/student' }, 'geolocation', (res) => { allowedGeolocation = res; });
    assert.strictEqual(allowedGeolocation, false);

    assert.strictEqual(permCheckHandler({ getURL: () => 'http://localhost:5173' }, 'fullscreen'), true);
    assert.strictEqual(permCheckHandler({ getURL: () => 'https://evil.example' }, 'fullscreen'), false);

    // Verify start-exam & end-exam lifecycle IPC
    ipcHandlers['start-exam']();
    assert.strictEqual(kioskState, true);
    assert.strictEqual(alwaysOnTopState, true);
    assert.ok(sentToRenderer.some((m) => m.ch === 'exam-started'));
    assert.ok(registeredShortcuts.includes('Alt+Tab'));

    ipcHandlers['end-exam']();
    assert.strictEqual(kioskState, false);
    assert.strictEqual(alwaysOnTopState, false);
    assert.strictEqual(unregisteredAll, true);
    assert.ok(sentToRenderer.some((m) => m.ch === 'exam-ended'));
  } finally {
    Module._load = origLoad;
  }
});
