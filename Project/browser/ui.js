const webview = document.getElementById('webview');
const urlbar = document.getElementById('urlbar');
const backBtn = document.getElementById('back-btn');
const forwardBtn = document.getElementById('forward-btn');
const reloadBtn = document.getElementById('reload-btn');
const goBtn = document.getElementById('go-btn');
const exitBtn = document.getElementById('exit-btn');
const permBtn = document.getElementById('perm-btn');
const toolbar = document.getElementById('toolbar');

// Ask OS for permissions
permBtn.addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    alert("Camera and Microphone permissions successfully granted to the Browser!");
    stream.getTracks().forEach(track => track.stop());
    webview.reload();
  } catch (err) {
    alert("Failed to get permissions: " + err.message + ". Please check your OS Privacy settings to ensure Desktop Apps can access the camera and microphone.");
  }
});

// Set preload script for webview
webview.setAttribute('preload', './preload.js');

// Navigation controls
backBtn.addEventListener('click', () => { if (webview.canGoBack()) webview.goBack(); });
forwardBtn.addEventListener('click', () => { if (webview.canGoForward()) webview.goForward(); });
reloadBtn.addEventListener('click', () => { webview.reload(); });

goBtn.addEventListener('click', () => {
  let url = urlbar.value.trim();
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = 'http://' + url;
  }
  // Prevent navigating outside localhost during development
  if (url.startsWith('http://localhost') || url.startsWith('http://127.0.0.1')) {
    webview.loadURL(url);
  } else {
    alert("Navigation restricted: Only examination platform origins are permitted.");
  }
});

urlbar.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    goBtn.click();
  }
});

webview.addEventListener('did-navigate', (e) => {
  urlbar.value = e.url;
});
webview.addEventListener('did-navigate-in-page', (e) => {
  urlbar.value = e.url;
});

// Listen to cheat trigger from main process via preload-ui bridge
if (window.shellAPI) {
  window.shellAPI.onTriggerCheat((reason) => {
    webview.send('request-student-info', reason);
  });

  window.shellAPI.onExamStarted(() => {
    urlbar.disabled = true;
    goBtn.style.display = 'none';
    permBtn.style.display = 'none';
    backBtn.disabled = true;
    forwardBtn.disabled = true;
    reloadBtn.disabled = true;
    exitBtn.style.display = 'block';
    toolbar.style.backgroundColor = '#f8d7da'; // Alert red to indicate lockdown
  });

  window.shellAPI.onExamEnded(() => {
    urlbar.disabled = false;
    goBtn.style.display = 'block';
    permBtn.style.display = 'block';
    backBtn.disabled = false;
    forwardBtn.disabled = false;
    reloadBtn.disabled = false;
    exitBtn.style.display = 'none';
    toolbar.style.backgroundColor = '#e3e5e8';
  });
}

// Handle Exit Button
exitBtn.addEventListener('click', () => {
  if (confirm("Are you sure you want to exit the secure examination mode? This will end the proctoring session.")) {
    if (window.shellAPI) {
      window.shellAPI.sendEndExam();
    }
    webview.executeJavaScript(`window.location.reload();`);
  }
});
