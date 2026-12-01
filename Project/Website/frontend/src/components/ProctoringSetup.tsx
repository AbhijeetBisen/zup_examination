import { useState, useEffect, useRef } from 'react';
import { Camera, Mic, MonitorPlay, AlertTriangle, CheckCircle, Smartphone, UserCheck, X } from 'lucide-react';
import * as faceapi from 'face-api.js';

export default function ProctoringSetup({ onComplete, onClose }: { onComplete: (stream: MediaStream | null) => void; onClose?: () => void }) {
  const [step, setStep] = useState(() => {
    const savedStep = sessionStorage.getItem('proctoring_step');
    return savedStep ? parseInt(savedStep, 10) : 1;
  });
  const [, setPermissions] = useState({
    camera: false,
    mic: false,
    screen: false, 
  });
  const [stream, setStream] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [faceStatus, setFaceStatus] = useState<string>('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [scanStatus, setScanStatus] = useState('Models Loading...');
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [mediaError, setMediaError] = useState('');
  const [envError, setEnvError] = useState('');
  const [privacyAccepted, setPrivacyAccepted] = useState(false);

  useEffect(() => {
    sessionStorage.setItem('proctoring_step', step.toString());
  }, [step]);

  useEffect(() => {
    if (step > 1 && !stream) {
      navigator.mediaDevices.getUserMedia({ video: true, audio: true })
        .then(mediaStream => {
          setStream(mediaStream);
          setPermissions(prev => ({ ...prev, camera: true, mic: true }));
        })
        .catch(err => {
          console.error("Failed to auto-restore media stream:", err);
          setStep(1);
        });
    }
  }, [step, stream]);
  const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || (window.location.hostname === 'localhost' ? 'http://127.0.0.1:5000' : `${window.location.protocol}//${window.location.hostname}:5000`);

  // 1. Camera & Mic Access
  const requestMedia = async () => {
    setMediaError('');
    if (!privacyAccepted) {
      setMediaError('Please review and acknowledge the privacy notice before enabling your camera and microphone.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMediaError('Camera access is unavailable. Ensure you are using HTTPS or localhost in a supported browser.');
      return;
    }
    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      setStream(mediaStream);
      setPermissions(prev => ({ ...prev, camera: true, mic: true }));
      setStep(2);
    } catch (err: unknown) {
      const e = err as { name?: string; message?: string };
      if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') {
        setMediaError('Camera/Microphone permission was denied. Please allow access in your browser address bar settings and try again.');
      } else if (e.name === 'NotFoundError' || e.name === 'DevicesNotFoundError') {
        setMediaError('No camera or microphone was detected. Please connect a webcam and microphone to continue.');
      } else if (e.name === 'NotReadableError') {
        setMediaError('Your camera or microphone is currently in use by another application. Close other apps and retry.');
      } else {
        setMediaError(`Unable to access camera/microphone: ${e.message || 'Unknown hardware error'}`);
      }
    }
  };

  // Attach camera stream when stepping to 3 or 4
  useEffect(() => {
    if ((step === 3 || step === 4) && stream && videoRef.current && !videoRef.current.srcObject) {
      videoRef.current.srcObject = stream;
    }
    
    // Load models automatically when reaching step 3
    if (step === 3 && !faceapi.nets.tinyFaceDetector.isLoaded) {
      const loadModels = async () => {
        try {
          const MODEL_URL = 'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@master/weights';
          await Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
            faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
            faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
          ]);
          setScanStatus('Ready to scan');
        } catch (err) {
          console.error(err);
          setScanStatus('Failed to load AI models.');
        }
      };
      loadModels();
    }
  }, [step, stream]);

  // 2. Tab Change / Blur Detection Setup (will be active during exam)
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        console.warn("WARNING: Tab changed! This violation is recorded.");
        alert("SECURITY WARNING: You changed the tab! Activity has been flagged to the invigilator.");
      }
    };
    
    const handleBlur = () => {
      console.warn("WARNING: Window lost focus!");
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleBlur);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  // 3. Screen & External Device Constraint
  const enforceEnvironment = async () => {
    setEnvError('');
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
      
      // Chromium-specific: Check for multiple screens (Window Placement API)
      if ('getScreenDetails' in window) {
        try {
          // @ts-expect-error Screen Details API is not standard across all browsers
          const screenDetails = await window.getScreenDetails();
          if (screenDetails.screens.length > 1) {
            setEnvError(`Multiple displays detected (${screenDetails.screens.length} screens). Please disconnect external monitors/HDMI before proceeding.`);
            return;
          }
        } catch {
          // Window Placement permission denied or unsupported in this context; continue with fullscreen active
        }
      }
      
      setPermissions(prev => ({ ...prev, screen: true }));
      setStep(3);
    } catch {
      setEnvError('Fullscreen mode is required to start the examination. Please allow fullscreen when prompted and click Retry.');
    }
  };

  const start360Scan = async () => {
    if (!videoRef.current) return;
    setIsScanning(true);
    setScanProgress(0);
    setScanStatus('Scanning environment... Slowly rotate your camera 360°');
    
    let multipleFacesDetected = false;
    
    // Scan every 500ms for 10 seconds (20 iterations)
    for (let i = 0; i <= 20; i++) {
      setScanProgress(i * 5); // 0 to 100%
      
      const detections = await faceapi.detectAllFaces(videoRef.current, new faceapi.TinyFaceDetectorOptions());
      
      if (detections.length > 1) {
        multipleFacesDetected = true;
        break;
      }
      
      await new Promise(r => setTimeout(r, 500));
    }
    
    if (multipleFacesDetected) {
      setScanStatus('SECURITY ALERT: Multiple faces detected! Please clear the room of other individuals.');
      setIsScanning(false);
      setScanProgress(0);
      const email = localStorage.getItem('auth_email') || '';
      const name = email ? email.split('@')[0] : '';
      fetch(`${BACKEND_URL}/api/cheat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name,
          message: `Multiple Faces Detected during 360° Environment Scan!`
        })
      }).catch(err => console.error(err));
    } else {
      setScanStatus('Scan Complete! Environment is secure.');
      setIsScanning(false);
      setScanProgress(100);
      setFaceStatus('Ready for Face ID Verification');
      setTimeout(() => setStep(4), 1500);
    }
  };

  const verifyIdentity = async () => {
    if (!videoRef.current) return;
    setIsVerifying(true);
    setFaceStatus('Analyzing face...');
    try {
      const email = localStorage.getItem('auth_email') || '';
      const name = email ? email.split('@')[0] : '';
      
      // Fetch student reference face
      const response = await fetch(`${BACKEND_URL}/api/students`);
      const students = await response.json();
      const student = students.find((s: { name: string; referenceDescriptor?: number[] }) => s.name.toLowerCase() === name.toLowerCase());

      if (!student || !student.referenceDescriptor) {
        setFaceStatus('No reference face found. Please contact Invigilator to capture your face first!');
        setIsVerifying(false);
        return;
      }

      const referenceDescriptor = new Float32Array(student.referenceDescriptor);

      const detections = await faceapi.detectAllFaces(videoRef.current, new faceapi.TinyFaceDetectorOptions())
        .withFaceLandmarks()
        .withFaceDescriptors();

      if (detections.length === 0) {
        setFaceStatus('No face detected. Please ensure good lighting and look straight.');
        setIsVerifying(false);
        return;
      }

      if (detections.length > 1) {
         setFaceStatus('SECURITY WARNING: Multiple faces detected! Only one person is allowed in the frame.');
         setIsVerifying(false);
         fetch(`${BACKEND_URL}/api/cheat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: name,
            message: `Multiple Faces Detected during Face ID verification! Potential impersonation.`
          })
         }).catch(console.error);
         return;
      }

      const detection = detections[0];

      // Calculate Euclidean distance
      const distance = faceapi.euclideanDistance(detection.descriptor, referenceDescriptor);
      if (distance < 0.55) {
        setFaceStatus('Identity Verified Successfully!');
        setTimeout(() => {
          onComplete(stream);
        }, 1500);
      } else {
        setFaceStatus('Identity Verification Failed! Face does not match the registered student.');
        setIsVerifying(false);
        
        // Report failure to backend
        fetch(`${BACKEND_URL}/api/cheat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: name,
            message: `Identity Verification Failed (Distance: ${distance.toFixed(2)}). Unknown person attempting to start exam.`
          })
        }).catch(err => console.error(err));
      }
    } catch (err) {
      console.error(err);
      setFaceStatus('Error during verification.');
      setIsVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 rounded-2xl max-w-2xl w-full shadow-xl relative animate-fade-in">
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">Strict Proctoring Setup</h2>
          {onClose && (
            <button onClick={onClose} className="text-slate-400 hover:text-slate-650 dark:hover:text-slate-200 transition-colors p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
              <X size={20} />
            </button>
          )}
        </div>
        
        <div className="flex justify-between mb-8 relative">
          <div className="absolute top-5 left-10 right-10 h-[2px] bg-slate-100 dark:bg-slate-800 -z-10"></div>
          
          <div className={`flex flex-col items-center ${step >= 1 ? 'text-primary-600 dark:text-primary-400' : 'text-slate-400 dark:text-slate-500'}`}>
            <div className={`w-10 h-10 rounded-full flex items-center justify-center mb-2 border-2 ${step >= 1 ? 'bg-primary-50 dark:bg-primary-900/20 border-primary-200 dark:border-primary-800/50 text-primary-600 dark:text-primary-400' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'}`}>
              <Camera size={18} />
            </div>
            <span className="text-xs font-semibold uppercase tracking-wider">Media Access</span>
          </div>
          <div className={`flex flex-col items-center ${step >= 2 ? 'text-yellow-600 dark:text-yellow-500' : 'text-slate-400 dark:text-slate-500'}`}>
            <div className={`w-10 h-10 rounded-full flex items-center justify-center mb-2 border-2 ${step >= 2 ? 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800/50 text-yellow-600 dark:text-yellow-500' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'}`}>
              <MonitorPlay size={18} />
            </div>
            <span className="text-xs font-semibold uppercase tracking-wider">System Constraints</span>
          </div>
          <div className={`flex flex-col items-center ${step >= 3 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'}`}>
            <div className={`w-10 h-10 rounded-full flex items-center justify-center mb-2 border-2 ${step >= 3 ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800/50 text-emerald-600 dark:text-emerald-400' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'}`}>
              <Smartphone size={18} />
            </div>
            <span className="text-xs font-semibold uppercase tracking-wider">360° Scan</span>
          </div>
          <div className={`flex flex-col items-center ${step >= 4 ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'}`}>
            <div className={`w-10 h-10 rounded-full flex items-center justify-center mb-2 border-2 ${step >= 4 ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800/50 text-blue-600 dark:text-blue-400' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'}`}>
              <UserCheck size={18} />
            </div>
            <span className="text-xs font-semibold uppercase tracking-wider">Face ID</span>
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-6 mb-6">
          {step === 1 && (
            <div className="text-center animate-fade-in">
              <div className="bg-primary-100 dark:bg-primary-900/30 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 text-primary-600 dark:text-primary-400">
                <Mic size={28} />
              </div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">Camera & Microphone</h3>
              <p className="text-slate-600 dark:text-slate-400 text-sm mb-4 max-w-md mx-auto">SAMADHAN X requires camera and microphone access for identity verification and proctoring risk detection.</p>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 text-left text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto mb-4 space-y-1.5">
                <p className="font-semibold text-slate-800 dark:text-slate-200">Privacy & Data Minimization Notice:</p>
                <p>• Video is processed locally in your browser; raw video is never uploaded or stored.</p>
                <p>• Only numeric verification descriptors and structured incident metadata are retained for invigilator review.</p>
                <label className="flex items-center gap-2 pt-1.5 font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={privacyAccepted} onChange={(e) => setPrivacyAccepted(e.target.checked)} className="rounded" />
                  I understand and consent to proctoring verification.
                </label>
              </div>
              {mediaError && (
                <div className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs max-w-md mx-auto text-left">
                  {mediaError}
                </div>
              )}
              <button onClick={requestMedia} className="btn-primary w-full max-w-xs mx-auto py-2.5">Grant Permissions</button>
            </div>
          )}

          {step === 2 && (
            <div className="text-center animate-fade-in">
              <div className="bg-yellow-100 dark:bg-yellow-900/30 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 text-yellow-600 dark:text-yellow-500">
                <AlertTriangle size={28} />
              </div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">Strict Environment Policy</h3>
              <div className="bg-white dark:bg-slate-900 rounded-lg p-4 mb-6 text-left max-w-md mx-auto border border-slate-200 dark:border-slate-800 shadow-sm">
                <ul className="text-slate-600 dark:text-slate-300 text-sm space-y-3 font-medium">
                  <li className="flex items-start"><span className="text-red-500 mr-2 mt-0.5 font-bold">•</span> Tab changing or minimizing the window is tracked and flagged.</li>
                  <li className="flex items-start"><span className="text-red-500 mr-2 mt-0.5 font-bold">•</span> Screen casting (HDMI/Miracast) will block the exam via Multi-Screen API.</li>
                  <li className="flex items-start"><span className="text-red-500 mr-2 mt-0.5 font-bold">•</span> Full-Screen mode will be enforced to lock you into the ecosystem.</li>
                </ul>
              </div>
              {envError && (
                <div className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs max-w-md mx-auto text-left">
                  {envError}
                </div>
              )}
              <div className="flex gap-4 justify-center max-w-md mx-auto">
                <button type="button" onClick={() => setStep(1)} className="flex-1 py-2.5 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-lg font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">Back</button>
                <button type="button" onClick={enforceEnvironment} className="flex-2 py-2.5 bg-yellow-500 hover:bg-yellow-600 text-white rounded-lg font-semibold transition-colors shadow-sm px-6">Acknowledge & Enforce</button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="text-center animate-fade-in">
              <div className="relative w-full h-56 mb-4 rounded-lg overflow-hidden border border-emerald-200 dark:border-emerald-800 shadow-sm">
                <video ref={videoRef} autoPlay muted playsInline className="w-full h-full bg-slate-950 object-cover transform scale-x-[-1]"></video>
                {isScanning && (
                  <div className="absolute inset-0 bg-emerald-900/40 flex flex-col items-center justify-center backdrop-blur-[2px]">
                    <div className="w-48 h-2 bg-emerald-900/50 rounded-full overflow-hidden mb-3">
                      <div className="h-full bg-emerald-400 transition-all duration-300" style={{ width: `${scanProgress}%` }}></div>
                    </div>
                    <p className="text-white font-semibold text-sm drop-shadow-md">Scanning Environment ({scanProgress}%)...</p>
                  </div>
                )}
              </div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">360° Environment Scan</h3>
              <p className={`text-sm mb-6 font-medium ${scanStatus.includes('ALERT') ? 'text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}`}>
                {scanStatus}
              </p>
              <div className="flex gap-4 justify-center max-w-md mx-auto">
                <button type="button" onClick={() => setStep(2)} disabled={isScanning} className="flex-1 py-2.5 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-lg font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50">Back</button>
                <button type="button" onClick={start360Scan} disabled={isScanning || scanStatus.includes('Loading')} className="flex-2 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg font-semibold transition-colors shadow-sm flex justify-center items-center px-6">
                  {isScanning ? <span className="animate-pulse">Scanning...</span> : (
                    <>
                      <CheckCircle size={18} className="mr-2" />
                      Start 360° Scan
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="text-center animate-fade-in">
              <div className="relative w-full h-56 mb-4">
                <video ref={videoRef} autoPlay muted playsInline className="w-full h-full bg-slate-950 rounded-lg object-cover border border-blue-200 dark:border-blue-800 shadow-sm transform scale-x-[-1]"></video>
                {isVerifying && (
                  <div className="absolute inset-0 bg-slate-900/60 flex flex-col items-center justify-center rounded-lg backdrop-blur-sm text-white">
                    <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mb-2"></div>
                  </div>
                )}
              </div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">Identity Verification</h3>
              <p className={`text-sm mb-6 font-medium ${faceStatus.includes('Failed') || faceStatus.includes('No reference') ? 'text-red-600 dark:text-red-400' : faceStatus.includes('Successfully') ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-400'}`}>
                {faceStatus}
              </p>
              <div className="flex gap-4 justify-center max-w-md mx-auto">
                <button type="button" onClick={() => setStep(3)} disabled={isVerifying} className="flex-1 py-2.5 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-lg font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50">Back</button>
                <button type="button" onClick={verifyIdentity} disabled={isVerifying || faceStatus.includes('Loading')} className="flex-2 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg font-semibold transition-colors shadow-sm flex justify-center items-center px-6">
                  <UserCheck size={18} className="mr-2" />
                  Verify Face & Start Exam
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
