# SAMADHAN X — Proctoring Architecture, Limitations & Privacy Policy

## 1. Risk-Detection & Review Model

SAMADHAN X treats automated proctoring as a **risk-detection and human-review system**, not an absolute guarantee against cheating.

- Every automated signal (face absence, multiple faces, gaze/head turn, tab visibility change, window blur, fullscreen exit) is recorded as a structured `proctoring_incident` with `attempt_id`, `incident_type`, `severity`, `occurred_at`, and `evidence_metadata`.
- Invigilators review incidents (`confirmed` vs. `dismissed` with `resolution_notes`) to account for false positives (e.g., lighting changes, brief glances, hardware glitches).

## 2. Known Client-Side Limitations

- **Browser & Electron Bypassability**: Client-side JavaScript and Electron kiosk/shortcut restrictions can be bypassed by determined users with OS-level tools, virtual machines, or external devices.
- **Face Detection Accuracy**: `face-api.js` and MediaPipe `FaceLandmarker` can produce false positives (poor lighting, glasses glare, camera angle) and false negatives.
- **Multi-Monitor & OS Restrictions**: The Window Placement API (`getScreenDetails`) is Chromium-specific and may not be available in all browsers or OS configurations. Global shortcut blocking (`Alt+Tab`, `Escape`) in Electron varies by operating system and window manager.

## 3. Privacy & Data Minimization

- **Just-in-Time Permissions**: Camera and microphone access are requested only when the student begins proctoring setup, with a clear explanation of why access is required.
- **No Raw Video Upload**: Live video frames are processed locally in the browser/client. Raw video streams are not uploaded or persisted on the backend.
- **Minimal Biometric Storage**: Only a 128-dimensional numeric face descriptor (used for identity comparison) and structured incident metadata (`faceCount`, `distance`, timestamps) are stored.
- **Access Control**: Proctoring incidents and reference descriptors are restricted to authenticated `invigilator` and `admin` roles.
- **Retention**: Incident records and descriptors should be purged after the examination appeal/retention window expires (configurable per institution policy).
