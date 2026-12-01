import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { Upload, MapPin, Clock, Bot, UserCheck, FileText, AlertTriangle, Lock, Smartphone, X, LogOut } from 'lucide-react';
import { AnimatePresence } from 'framer-motion';
import SeatMap3D from '../components/SeatMap3D';
import ProctoringSetup from '../components/ProctoringSetup';
import { FaceLandmarker, ObjectDetector, FilesetResolver } from "@mediapipe/tasks-vision";
import Tesseract from 'tesseract.js';
import { jsPDF } from 'jspdf';
import { io } from 'socket.io-client';
import { apiRequest, BACKEND_URL } from '../services/apiService';

declare global {
  interface Window {
    electronAPI?: {
      startExam: () => void;
      endExam: () => void;
    };
  }
}

export default function StudentDashboard() {
  const [ocrStatus, setOcrStatus] = useState<'idle' | 'processing' | 'done' | 'error'>('idle');
  const [extractedRollNo, setExtractedRollNo] = useState<string>('');
  const [preprocessingStep, setPreprocessingStep] = useState<string>('');

  const seatingDetails = React.useMemo(() => {
    if (!extractedRollNo || extractedRollNo === 'Not Found') {
      return { block: 'Block A', hall: 'Hall 3', floor: 1, row: 4, col: 12 };
    }
    let hash = 0;
    for (let i = 0; i < extractedRollNo.length; i++) {
      hash = (hash << 5) - hash + extractedRollNo.charCodeAt(i);
      hash |= 0; 
    }
    hash = Math.abs(hash);
    const blocks = ['Block A', 'Block B', 'Block C', 'Block D'];
    const floors = [1, 2, 3, 4, 5];
    const halls = ['Hall 1', 'Hall 2', 'Hall 3', 'Hall 4'];
    return {
      block: blocks[hash % blocks.length],
      hall: halls[hash % halls.length],
      floor: floors[hash % floors.length],
      row: (hash % 10) + 1,
      col: (hash % 20) + 1
    };
  }, [extractedRollNo]);

  const processImageWithSimulatedOpenCV = async (file: File): Promise<string> => {
    return new Promise((resolve) => {
      const img = new Image();
      const reader = new FileReader();
      reader.onload = (e) => {
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve(e.target?.result as string);
          
          ctx.drawImage(img, 0, 0);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const data = imageData.data;
          
          // Grayscale & Contrast (Simulating OpenCV preprocessing)
          for (let i = 0; i < data.length; i += 4) {
            const avg = (data[i] + data[i+1] + data[i+2]) / 3;
            const contrast = 1.2;
            const factor = (259 * (contrast * 255 + 255)) / (255 * (259 - contrast * 255));
            const newColor = factor * (avg - 128) + 128;
            
            data[i] = newColor;
            data[i+1] = newColor;
            data[i+2] = newColor;
          }
          ctx.putImageData(imageData, 0, 0);
          resolve(canvas.toDataURL('image/jpeg'));
        };
        img.src = e.target?.result as string;
      };
      reader.readAsDataURL(file);
    });
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      try {
        setOcrStatus('processing');
        setPreprocessingStep('Preprocessing Image (OpenCV Simulation)...');
        
        const processedImageBase64 = await processImageWithSimulatedOpenCV(e.target.files[0]);
        
        setPreprocessingStep('Running OCR (PaddleOCR Engine)...');
        
        const { data: { text } } = await Tesseract.recognize(
          processedImageBase64,
          'eng'
        );
        
        setPreprocessingStep('Applying AI Logic & Regex...');
        
        const extractIdFromText = (ocrText: string) => {
          const normalizedText = ocrText.replace(/\n/g, ' ');
          const keywords = [
            'Roll Number', 'Registration Number', 'Application Number', 'Candidate ID', 'User ID', 'Login ID',
            'Enrollment Number', 'Enrolment Number', 'University Roll Number', 'Scholar Number', 'PRN Number', 'Student ID',
            'Candidate Roll Number'
          ];
          
          const keywordsPattern = keywords.map(k => k.split(' ').join('\\s+')).join('|');
          const regex = new RegExp(`(?:${keywordsPattern})\\s*[:\\-#]?\\s*([A-Za-z0-9\\-]+)`, 'i');
          
          const match = normalizedText.match(regex);
          if (match && match[1]) {
            return match[1].replace(/-$/, '').trim().toUpperCase();
          }
          
          const fallbackMatch = normalizedText.match(/(CS-\d{4}-\d{3})/i);
          if (fallbackMatch) {
            return fallbackMatch[1].toUpperCase();
          }
          
          return null;
        };

        const extractedId = extractIdFromText(text);
        
        setTimeout(() => {
          if (extractedId) {
            setExtractedRollNo(extractedId);
          } else {
            setExtractedRollNo('Not Found');
          }
          setOcrStatus('done');
          setPreprocessingStep('');
        }, 1000);
        
      } catch (err) {
         console.error(err);
         setOcrStatus('error');
         setPreprocessingStep('');
      }
    }
  };

  const [messages, setMessages] = useState([
    { role: 'bot', text: 'Hello John! I\'m your Samadhan assistant. How can I help you with your upcoming Advanced Algorithms exam or anything related to education?' }
  ]);
  const [inputValue, setInputValue] = useState('');
  const [show3DMap, setShow3DMap] = useState(false);
  const [showProctoring, setShowProctoring] = useState(() => {
    return sessionStorage.getItem('show_proctoring') === 'true';
  });
  const [examStarted, setExamStarted] = useState(false);

  useEffect(() => {
    if (showProctoring) {
      sessionStorage.setItem('show_proctoring', 'true');
    } else {
      sessionStorage.removeItem('show_proctoring');
    }
  }, [showProctoring]);
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const [examTerminated, setExamTerminated] = useState(false);
  const [terminationReason, setTerminationReason] = useState<string | null>(null);
  const [cameraDisconnected, setCameraDisconnected] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [show360Toast, setShow360Toast] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const prevQuestion = useRef(0);

  const [examState, setExamState] = useState<{ isStarted: boolean, startTime: number | null, durationMs: number, paperText: string | null }>({
    isStarted: false,
    startTime: null,
    durationMs: 3 * 60 * 60 * 1000,
    paperText: null
  });
  const [timeLeftStr, setTimeLeftStr] = useState("03:00:00");
  const [eligibleExams, setEligibleExams] = useState<Array<{
    id: number; title: string; description: string; durationMinutes: number; status: string;
    attemptStatus?: string | null; score?: number | null; maxScore?: number | null;
  }>>([]);
  const [selectedExamId, setSelectedExamId] = useState<number | null>(null);
  const [activeAttemptId, setActiveAttemptId] = useState<number | null>(null);
  const [attemptExpiresAt, setAttemptExpiresAt] = useState<number | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [socketConnected, setSocketConnected] = useState(false);
  const [submissionReceipt, setSubmissionReceipt] = useState<{
    id: number; status: string; score: number; maxScore: number; submittedAt: string;
  } | null>(null);

  useEffect(() => {
    apiRequest('/api/student/examinations')
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          setEligibleExams(data);
          const firstOpen = data.find((e) => e.status === 'active' || e.status === 'published') || data[0];
          setSelectedExamId(firstOpen.id);
        }
      })
      .catch(() => {});

    fetch(`${BACKEND_URL}/api/exam-state`)
      .then(res => res.json())
      .then(data => {
        if (data) setExamState(data);
      })
      .catch(console.error);

    const token = localStorage.getItem('auth_token');
    const socket = io(BACKEND_URL, {
      auth: { token },
      reconnection: true,
      reconnectionAttempts: 10
    });

    socket.on('connect', () => {
      setSocketConnected(true);
      if (selectedExamId) {
        socket.emit('join_exam_session', { examId: selectedExamId });
      }
    });

    socket.on('disconnect', () => {
      setSocketConnected(false);
    });

    socket.on('exam_broadcasted', (state: { isStarted: boolean; startTime: number | null; durationMs: number; paperText: string | null }) => {
      setExamState(state);
    });

    socket.on('exam_ended', () => {
      setAttemptExpiresAt(Date.now());
    });

    return () => {
      if (selectedExamId) {
        socket.emit('leave_exam_session', { examId: selectedExamId });
      }
      socket.disconnect();
    };
  }, [selectedExamId]);

  useEffect(() => {
    const targetEndTime = attemptExpiresAt || (examState.isStarted && examState.startTime ? examState.startTime + examState.durationMs : null);
    if (!targetEndTime) {
       return;
    }

    const interval = setInterval(() => {
      const now = Date.now();
      const remainingMs = targetEndTime - now;

      if (remainingMs <= 0) {
        setTimeLeftStr("00:00:00");
        clearInterval(interval);
        if (examStarted && !examTerminated) {
           setExamTerminated(true);
           setTerminationReason("Time's up! Your exam has been automatically submitted.");
        }
      } else {
        const h = Math.floor(remainingMs / (1000 * 60 * 60));
        const m = Math.floor((remainingMs % (1000 * 60 * 60)) / (1000 * 60));
        const s = Math.floor((remainingMs % (1000 * 60)) / 1000);
        setTimeLeftStr(
          `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
        );
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [examState, attemptExpiresAt, examStarted, examTerminated]);

  const studentName = localStorage.getItem('auth_name') || 'Student';
  const studentEmail = localStorage.getItem('auth_email') || 'student@example.com';

  const [warnings, setWarnings] = useState(0);
  const [proctorMessage, setProctorMessage] = useState("Initializing Proctoring...");
  const [materialsVerified, setMaterialsVerified] = useState(false);
  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const objectDetectorRef = useRef<ObjectDetector | null>(null);
  const requestRef = useRef<number>(0);
  const violationCooldown = useRef(false);

  useEffect(() => {
    const initModel = async () => {
      try {
        const filesetResolver = await FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm"
        );
        landmarkerRef.current = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
            delegate: "GPU"
          },
          outputFaceBlendshapes: true,
          runningMode: "VIDEO",
          numFaces: 5
        });
        
        objectDetectorRef.current = await ObjectDetector.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite",
            delegate: "GPU"
          },
          scoreThreshold: 0.5,
          runningMode: "VIDEO"
        });

        setProctorMessage("Please show your Pen & Copy to the camera");
      } catch (e) {
        console.error("Failed to load MediaPipe models", e);
      }
    };
    initModel();
  }, []);

  const fallbackQuestions = [
    { id: 1, text: "Which of the following sorting algorithms has the best average-case time complexity?", options: ["Quick Sort", "Bubble Sort", "Insertion Sort", "Selection Sort"] },
    { id: 2, text: "In a binary search tree, which traversal visits the nodes in sorted order?", options: ["Pre-order", "In-order", "Post-order", "Level-order"] },
    { id: 3, text: "What is the time complexity of searching an element in a hash table with perfect hashing?", options: ["O(1)", "O(n)", "O(log n)", "O(n log n)"] },
    { id: 4, text: "Which data structure is typically used to implement recursion?", options: ["Queue", "Stack", "Linked List", "Tree"] },
    { id: 5, text: "What is the maximum number of edges in a bipartite graph with n vertices?", options: ["n^2 / 4", "n^2 / 2", "n(n-1) / 2", "n - 1"] },
  ];
  const [questions, setQuestions] = useState(fallbackQuestions);
  const [currentQuestion, setCurrentQuestion] = useState(0);
  const [answers, setAnswers] = useState<Record<number, string>>({});

  const reportProctoringIncident = useCallback((
    incidentType: string,
    severity: 'low' | 'medium' | 'high' | 'critical',
    message: string,
    evidenceMetadata: Record<string, unknown> = {}
  ) => {
    const email = localStorage.getItem('auth_email') || '';
    const name = localStorage.getItem('auth_name') || (email ? email.split('@')[0] : 'Unknown Student');

    fetch(`${BACKEND_URL}/api/cheat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        message,
        incidentType,
        severity,
        attemptId: activeAttemptId,
        evidenceMetadata: {
          ...evidenceMetadata,
          reportedAt: new Date().toISOString()
        }
      })
    }).catch(err => console.error('Failed to report proctoring incident:', err));
  }, [activeAttemptId]);

  const terminateExam = useCallback((reason: string = "You violated the strict full-screen policy.") => {
    if (mediaStream) {
      mediaStream.getTracks().forEach(track => track.stop());
      setMediaStream(null);
    }
    setExamTerminated(true);
    setTerminationReason(reason);
    if (requestRef.current) cancelAnimationFrame(requestRef.current);

    reportProctoringIncident('exam_terminated', 'critical', `Exam Terminated: ${reason}`, { reason });
  }, [mediaStream, reportProctoringIncident]);

  const handleViolation = useCallback((incidentType: string = 'looking_away', detail: string = 'User looking away from screen.') => {
    if (violationCooldown.current || examTerminated) return;

    setProctorMessage(`Warning: ${detail}`);
    violationCooldown.current = true;
    setTimeout(() => { violationCooldown.current = false; }, 5000);

    setWarnings(prev => {
      const newWarnings = prev + 1;
      const severity = newWarnings >= 2 ? 'high' : 'medium';

      reportProctoringIncident(
        incidentType,
        severity,
        newWarnings >= 2 ? `Multiple proctoring warnings (${newWarnings}): ${detail}` : `Proctoring Warning: ${detail}`,
        { warningCount: newWarnings, incidentType }
      );

      if (newWarnings >= 3) {
        terminateExam(`Repeated proctoring violations (${detail}).`);
      }
      return newWarnings;
    });
  }, [examTerminated, reportProctoringIncident, terminateExam]);

  useEffect(() => {
    if (examStarted && currentQuestion !== prevQuestion.current) {
      if (currentQuestion > 0 && currentQuestion % 2 === 0) {
        const timer = setTimeout(() => {
          setShow360Toast(true);
          const hideTimer = setTimeout(() => setShow360Toast(false), 15000);
          return () => clearTimeout(hideTimer);
        }, 0);
        return () => clearTimeout(timer);
      }
      prevQuestion.current = currentQuestion;
    }
  }, [currentQuestion, examStarted]);

  useEffect(() => {
    let reqId: number;

    const detectFace = () => {
      if (videoRef.current && videoRef.current.readyState >= 2) {
        let isUnlocked = false;
        setMaterialsVerified(prev => {
          isUnlocked = prev;
          return prev;
        });

        if (!isUnlocked && objectDetectorRef.current) {
          const objResults = objectDetectorRef.current.detectForVideo(videoRef.current, performance.now());
          // COCO model detects "book" which serves as a proxy for copy/notebook, or "cell phone", etc.
          const foundMaterials = objResults.detections.some(d => 
             d.categories.some(c => c.categoryName === 'book' || c.categoryName === 'bottle' || c.categoryName === 'cup' || c.categoryName === 'cell phone')
          );
          
          if (foundMaterials) {
            setMaterialsVerified(true);
            isUnlocked = true;
            setProctorMessage("Face Verified");
          } else {
            setProctorMessage("Show Pen/Copy to unlock exam");
          }
        }

        if (isUnlocked && landmarkerRef.current) {
          const results = landmarkerRef.current.detectForVideo(videoRef.current, performance.now());
          
          if (results.faceLandmarks && results.faceLandmarks.length > 1) {
            handleViolation('multiple_faces', `Multiple faces detected (${results.faceLandmarks.length} faces in frame).`);
            return;
          }

          if (results.faceBlendshapes && results.faceBlendshapes.length > 0) {
            const blendshapes = results.faceBlendshapes[0].categories;
            const eyeLookOutLeft = blendshapes.find(b => b.categoryName === "eyeLookOutLeft")?.score || 0;
            const eyeLookOutRight = blendshapes.find(b => b.categoryName === "eyeLookOutRight")?.score || 0;
            const eyeLookUpLeft = blendshapes.find(b => b.categoryName === "eyeLookUpLeft")?.score || 0;
            const eyeLookDownLeft = blendshapes.find(b => b.categoryName === "eyeLookDownLeft")?.score || 0;
            
            // Increase threshold to avoid false positives, ~0.65 to 0.75 range
            const isLookingAway = eyeLookOutLeft > 0.7 || eyeLookOutRight > 0.7 || eyeLookUpLeft > 0.65 || eyeLookDownLeft > 0.65;
            
            let headTurned = false;
            if (results.faceLandmarks && results.faceLandmarks.length > 0) {
              const landmarks = results.faceLandmarks[0];
              const nose = landmarks[1];
              const leftEye = landmarks[33];
              const rightEye = landmarks[263];
              
              const leftDist = Math.sqrt(Math.pow(nose.x - leftEye.x, 2) + Math.pow(nose.y - leftEye.y, 2) + Math.pow(nose.z - leftEye.z, 2));
              const rightDist = Math.sqrt(Math.pow(nose.x - rightEye.x, 2) + Math.pow(nose.y - rightEye.y, 2) + Math.pow(nose.z - rightEye.z, 2));
              
              // Ratio greater than 2.5 means head is turned significantly to one side
              if (Math.max(leftDist, rightDist) / Math.min(leftDist, rightDist) > 2.5) {
                headTurned = true;
              }
            }

            if (isLookingAway || headTurned) {
              handleViolation('looking_away', 'Student looking away from screen.');
            } else {
              if (!violationCooldown.current) {
                setProctorMessage("Face Verified");
              }
            }
          } else {
            // No face detected
            handleViolation('no_face_detected', 'No face detected in camera frame.');
          }
        }
      }
      
      // Only continue if exam is not terminated
      if (!examTerminated) {
        reqId = requestAnimationFrame(detectFace);
      }
    };

    if (examStarted && videoRef.current && mediaStream) {
      videoRef.current.srcObject = mediaStream;
      videoRef.current.onloadeddata = () => {
        detectFace();
      };
    }
    return () => {
      if (reqId) cancelAnimationFrame(reqId);
    };
  }, [examStarted, mediaStream, examTerminated, handleViolation]);

  useEffect(() => {
    if (!examStarted || examTerminated) return;

    const handleFullscreenChange = () => {
      if (!document.fullscreenElement) {
        handleViolation('fullscreen_exit', 'Exited fullscreen mode during examination.');
      }
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleViolation('tab_switch', 'Switched browser tab or minimized window.');
      }
    };
    const handleWindowBlur = () => {
      handleViolation('window_blur', 'Examination window lost focus.');
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);

    // Monitor camera track health
    const videoTrack = mediaStream?.getVideoTracks()?.[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        setCameraDisconnected(true);
        reportProctoringIncident('camera_disconnected', 'high', 'Camera stream disconnected during examination.');
      };
    }

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [examStarted, examTerminated, mediaStream, handleViolation, reportProctoringIncident]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const generateAIResponse = (query: string) => {
    const lowerQuery = query.toLowerCase();
    
    // Check if it's a basic greeting or thanks
    const isGreeting = lowerQuery.includes('hi') || lowerQuery.includes('hello') || lowerQuery.includes('hey');
    const isThanks = lowerQuery.includes('thank');
    
    // Check for website/platform/exams keywords
    const isWebsiteRelated = 
      lowerQuery.includes('samadhan') || 
      lowerQuery.includes('website') || 
      lowerQuery.includes('platform') ||
      lowerQuery.includes('system') ||
      lowerQuery.includes('portal') ||
      lowerQuery.includes('dashboard') ||
      lowerQuery.includes('exam') || 
      lowerQuery.includes('test') || 
      lowerQuery.includes('algorithm') ||
      lowerQuery.includes('syllabus') ||
      lowerQuery.includes('time') ||
      lowerQuery.includes('schedule') ||
      lowerQuery.includes('date') ||
      lowerQuery.includes('calculator') || 
      lowerQuery.includes('carry') || 
      lowerQuery.includes('allow') ||
      lowerQuery.includes('rule') ||
      lowerQuery.includes('device') ||
      lowerQuery.includes('phone') ||
      lowerQuery.includes('watch') ||
      lowerQuery.includes('admit card') || 
      lowerQuery.includes('upload') ||
      lowerQuery.includes('ocr') ||
      lowerQuery.includes('verify') ||
      lowerQuery.includes('verification') ||
      lowerQuery.includes('seat') || 
      lowerQuery.includes('where') ||
      lowerQuery.includes('map') ||
      lowerQuery.includes('navigate') ||
      lowerQuery.includes('navigation') ||
      lowerQuery.includes('room') ||
      lowerQuery.includes('hall') ||
      lowerQuery.includes('block') ||
      lowerQuery.includes('proctor') ||
      lowerQuery.includes('warning') ||
      lowerQuery.includes('cheat') ||
      lowerQuery.includes('camera') ||
      lowerQuery.includes('scan') ||
      lowerQuery.includes('360');

    if (!isWebsiteRelated && !isGreeting && !isThanks) {
      return "I can't understand. I can only assist you with queries related to the SAMADHAN X platform, your exams, seat navigation, rules, or admit card verification.";
    }

    if (lowerQuery.includes('samadhan') || lowerQuery.includes('website') || lowerQuery.includes('platform') || lowerQuery.includes('portal') || lowerQuery.includes('system') || lowerQuery.includes('dashboard')) {
      return "SAMADHAN X is an AI-powered examination ecosystem. It provides secure onboarding, real-time monitoring, and smart features like face verification, 3D seat navigation, and automatic proctoring to make exams fair and seamless.";
    }
    if (lowerQuery.includes('calculator') || lowerQuery.includes('carry') || lowerQuery.includes('allow') || lowerQuery.includes('rule') || lowerQuery.includes('phone') || lowerQuery.includes('watch') || lowerQuery.includes('device')) {
      return "For the Advanced Algorithms exam, only non-programmable scientific calculators and blue/black ballpoint pens are allowed. Smartwatches, mobile phones, bags, and unauthorized materials are strictly prohibited inside the hall.";
    }
    if (lowerQuery.includes('admit card') || lowerQuery.includes('upload') || lowerQuery.includes('ocr') || lowerQuery.includes('verify') || lowerQuery.includes('verification')) {
      return "You can upload your admit card PDF/image in the 'Admit Card Upload' section of this student dashboard. The platform's OCR engine will automatically verify your credentials.";
    }
    if (lowerQuery.includes('seat') || lowerQuery.includes('where') || lowerQuery.includes('map') || lowerQuery.includes('navigate') || lowerQuery.includes('navigation') || lowerQuery.includes('room') || lowerQuery.includes('hall') || lowerQuery.includes('block')) {
      return "Your seat is assigned at Block A, Hall 3, Row 4, Seat 12. Click the 'Open 3D Map' button in the Seat Navigation card to view your seat placement visually.";
    }
    if (lowerQuery.includes('exam') || lowerQuery.includes('test') || lowerQuery.includes('algorithm') || lowerQuery.includes('syllabus') || lowerQuery.includes('time') || lowerQuery.includes('schedule') || lowerQuery.includes('date')) {
      return "Your upcoming exam 'Advanced Algorithms' is scheduled for today at 09:00 AM. The syllabus covers sorting algorithms, binary search trees, hash tables, and dynamic programming.";
    }
    if (lowerQuery.includes('proctor') || lowerQuery.includes('warning') || lowerQuery.includes('cheat') || lowerQuery.includes('camera') || lowerQuery.includes('scan') || lowerQuery.includes('360')) {
      return "The platform features real-time AI Proctoring. You must keep your face visible to the camera, avoid looking away, and show your exam materials (pen & copy) to start. If you look away repeatedly, the exam will be terminated.";
    }
    if (isGreeting) {
      return "Hello John! How can I assist you with your SAMADHAN X platform queries, seat details, or exam guidelines today?";
    }
    if (isThanks) {
      return "You're welcome! Let me know if you have any other questions regarding your exam or the SAMADHAN X platform. Good luck!";
    }

    return "I can't understand. Please ask me about SAMADHAN X features, exam rules, timings, seat placement, or admit card uploads.";
  };

  const handleSendMessage = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputValue.trim()) return;

    const userMessage = inputValue.trim();
    setMessages(prev => [...prev, { role: 'user', text: userMessage }]);
    setInputValue('');

    // Simulate typing delay
    setTimeout(() => {
      const response = generateAIResponse(userMessage);
      setMessages(prev => [...prev, { role: 'bot', text: response }]);
    }, 1000);
  };

  if (examTerminated && terminationReason) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center text-center p-8 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/50 rounded-2xl shadow-sm">
        <AlertTriangle size={56} className="text-red-500 mb-4" />
        <h1 className="text-3xl font-bold text-red-600 dark:text-red-400 mb-2">Examination Session Terminated</h1>
        <p className="text-slate-600 dark:text-slate-300 max-w-lg mb-4">{terminationReason}</p>
        <p className="text-xs text-slate-500">This incident has been logged for invigilator review.</p>
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-fade-in">
      {cameraDisconnected && examStarted && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-amber-800 dark:text-amber-200 text-sm font-medium">
            <AlertTriangle size={20} className="text-amber-600" />
            <span>Camera stream disconnected. Please reconnect your webcam to continue proctored examination.</span>
          </div>
          <button
            onClick={async () => {
              try {
                const newStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
                setMediaStream(newStream);
                setCameraDisconnected(false);
              } catch {
                alert('Unable to reconnect camera. Check browser permissions.');
              }
            }}
            className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-xs font-semibold"
          >
            Reconnect Camera
          </button>
        </div>
      )}
      <header className="mb-8 flex justify-between items-start flex-wrap gap-4 relative z-50">
        <div>
          <h1 className="text-3xl font-bold mb-2">{examStarted ? 'Examination in Progress' : 'Student Dashboard'}</h1>
          <p className="text-slate-600 dark:text-slate-400">
            {examStarted ? 'Advanced Algorithms - Do not exit full screen mode.' : 'Welcome back. Manage your examination journey here.'}
          </p>
        </div>
        
        <div className="flex items-center gap-4 relative">
          {!examStarted ? (
            <button onClick={() => setShowProctoring(true)} className="btn-primary py-2.5 px-6 font-semibold shadow-sm">
              Start Examination Setup
            </button>
          ) : (
            <div className="flex gap-4">
              <div className="px-4 py-2 bg-red-50 text-red-700 border border-red-200 dark:bg-red-900/20 dark:border-red-800/30 dark:text-red-400 rounded-lg font-medium flex items-center shadow-sm">
                <span className="w-2 h-2 rounded-full bg-red-500 mr-2 animate-pulse"></span>
                Live Monitored
              </div>
              <div className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center border ${socketConnected ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-400 dark:border-emerald-800/30' : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/20 dark:text-amber-400'}`}>
                <span className={`w-2 h-2 rounded-full mr-2 ${socketConnected ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'}`}></span>
                {socketConnected ? 'Connected' : 'Reconnecting...'}
              </div>
              <button onClick={async () => {
                 if (window.confirm("Are you sure you want to submit your exam?")) {
                    setExamTerminated(true);
                    if (mediaStream) {
                      mediaStream.getTracks().forEach(track => track.stop());
                      setMediaStream(null);
                    }
                    if (window.electronAPI) {
                       window.electronAPI.endExam();
                    }
                    if (activeAttemptId) {
                      try {
                        const res = await apiRequest(`/api/student/attempts/${activeAttemptId}/submit`, { method: 'POST' });
                        if (res?.attempt) {
                          setSubmissionReceipt(res.attempt);
                          setExamStarted(false);
                          return;
                        }
                      } catch (err) {
                        console.error('Submission error:', err);
                      }
                    }
                    alert("Exam submitted successfully!");
                    window.location.reload();
                 }
              }} className="btn-primary py-2 px-6 font-semibold shadow-sm">
                Submit Exam
              </button>
            </div>
          )}

          {/* Profile Button */}
          <div className="relative ml-2">
            <button 
              onClick={() => setShowProfile(!showProfile)}
              className="flex items-center space-x-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-1.5 rounded-full hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
              <div className="w-10 h-10 rounded-full bg-primary-100 dark:bg-primary-900/30 text-primary-600 flex items-center justify-center font-bold text-lg">
                {studentName.charAt(0).toUpperCase()}
              </div>
            </button>
            
            <AnimatePresence>
              {showProfile && (
                <motion.div 
                  initial={{ opacity: 0, y: 10, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.95 }}
                  transition={{ duration: 0.15 }}
                  className="absolute right-0 top-14 w-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl overflow-hidden"
                >
                  <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 flex items-center space-x-3">
                    <div className="w-12 h-12 rounded-full bg-primary-100 dark:bg-primary-900/30 text-primary-600 flex items-center justify-center font-bold text-xl flex-shrink-0">
                      {studentName.charAt(0).toUpperCase()}
                    </div>
                    <div className="overflow-hidden">
                      <h3 className="font-bold text-slate-900 dark:text-white truncate" title={studentName}>{studentName}</h3>
                      <p className="text-xs text-slate-500 truncate" title={studentEmail}>{studentEmail}</p>
                    </div>
                  </div>
                  <div className="p-2">
                    <button onClick={() => {
                      localStorage.clear();
                      window.location.href = '/';
                    }} className="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-900/10 rounded-md transition-colors flex items-center font-medium">
                      <LogOut size={16} className="mr-2" />
                      Sign Out
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </header>

      {examStarted ? (
        <div className="grid lg:grid-cols-4 gap-8">
          {/* Exam Questions Section */}
          <div className="lg:col-span-3 space-y-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-xl p-8 min-h-[60vh] flex flex-col relative overflow-hidden">
               <div className="absolute top-0 left-0 w-full h-1 bg-slate-100 dark:bg-slate-800">
                  <div className="h-full bg-primary-600 transition-all duration-300" style={{ width: `${((currentQuestion + 1) / questions.length) * 100}%` }}></div>
               </div>
               
               <div className="flex justify-between items-center mb-8 mt-4 text-sm font-medium text-slate-500 dark:text-slate-400">
                  <span>Question {currentQuestion + 1} of {questions.length}</span>
                  <div className="flex items-center gap-2">
                    {saveStatus === 'saving' && <span className="text-xs text-amber-500">Saving...</span>}
                    {saveStatus === 'saved' && <span className="text-xs text-emerald-500">Saved</span>}
                    {saveStatus === 'error' && <span className="text-xs text-red-500">Save failed</span>}
                    <span className="bg-slate-50 dark:bg-slate-800 px-3 py-1 rounded-md border border-slate-200 dark:border-slate-700">+4 Marks | -1 Negative</span>
                  </div>
               </div>
               
               {examState.paperText ? (
                 <div className="flex-1 mt-4">
                   <h2 className="text-xl font-bold mb-4 text-slate-800 dark:text-slate-200 border-b border-slate-200 dark:border-slate-700 pb-2">Exam Question Paper</h2>
                   <div className="bg-slate-50 dark:bg-slate-950 p-6 rounded-xl border border-slate-200 dark:border-slate-800 h-[400px] overflow-y-auto whitespace-pre-wrap font-mono text-sm text-slate-700 dark:text-slate-300">
                     {examState.paperText}
                   </div>
                   <div className="mt-6 flex justify-end">
                     <button onClick={() => {
                       const doc = new jsPDF();
                       const splitText = doc.splitTextToSize(examState.paperText || ' ', 180);
                       doc.text(splitText, 15, 15);
                       doc.save('exam_questions.pdf');
                     }} className="btn-secondary px-6 py-2 flex items-center">
                       Download Question Paper (PDF)
                     </button>
                   </div>
                 </div>
               ) : (
                 <>
                   <h3 className="text-2xl font-semibold mb-8 text-slate-900 dark:text-white leading-relaxed">
                     {questions[currentQuestion].id}. {questions[currentQuestion].text}
                   </h3>
               
               <div className={`space-y-4 mb-auto relative ${!materialsVerified ? 'opacity-50 pointer-events-none select-none' : ''}`}>
                 {!materialsVerified && (
                   <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-white/60 dark:bg-slate-900/60 backdrop-blur-sm rounded-xl border border-slate-200 dark:border-slate-700">
                     <Lock size={32} className="text-slate-500 mb-2" />
                     <p className="font-semibold text-slate-700 dark:text-slate-200">Exam Locked</p>
                     <p className="text-sm text-slate-500">Please show your pen & copy to the camera to unlock</p>
                   </div>
                 )}
                 {questions[currentQuestion].options.map((option, idx) => {
                   const isSelected = answers[currentQuestion] === option;
                   return (
                     <label 
                       key={idx} 
                       className={`flex items-center p-4 rounded-xl border-2 transition-all duration-200 ${
                         !materialsVerified ? 'cursor-not-allowed' : 'cursor-pointer'
                       } ${
                         isSelected 
                           ? 'border-primary-500 bg-primary-50 dark:bg-primary-500/10' 
                           : 'border-slate-200 dark:border-slate-700 hover:border-primary-300 dark:hover:border-primary-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                       }`}
                     >
                       <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center mr-4 ${
                         isSelected ? 'border-primary-500' : 'border-slate-300 dark:border-slate-600'
                       }`}>
                         {isSelected && <div className="w-3 h-3 rounded-full bg-primary-500"></div>}
                       </div>
                       <input 
                         type="radio" 
                         name={`question-${currentQuestion}`} 
                         value={option}
                         checked={isSelected}
                         disabled={!materialsVerified}
                         onChange={() => {
                            if (materialsVerified) {
                               setAnswers(prev => ({ ...prev, [currentQuestion]: option }));
                               if (activeAttemptId && questions[currentQuestion]) {
                                 setSaveStatus('saving');
                                 apiRequest(`/api/student/attempts/${activeAttemptId}/answers`, {
                                   method: 'PUT',
                                   body: JSON.stringify({
                                     questionId: questions[currentQuestion].id,
                                     answer: option
                                   })
                                 })
                                 .then(() => setSaveStatus('saved'))
                                 .catch(() => setSaveStatus('error'));
                               }
                            }
                         }}
                         className="hidden"
                       />
                       <span className={`text-lg ${isSelected ? 'text-primary-700 dark:text-primary-300 font-medium' : 'text-slate-700 dark:text-slate-300'}`}>
                         {option}
                       </span>
                     </label>
                   );
                 })}
               </div>

               <div className="flex justify-between items-center mt-12 pt-6 border-t border-slate-200 dark:border-slate-700">
                 <button 
                   onClick={() => setCurrentQuestion(prev => Math.max(0, prev - 1))}
                   disabled={currentQuestion === 0}
                   className="px-6 py-3 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed font-medium transition-colors"
                 >
                   Previous
                 </button>
                 <button 
                   onClick={() => setCurrentQuestion(prev => Math.min(questions.length - 1, prev + 1))}
                   disabled={currentQuestion === questions.length - 1}
                   className="btn-primary px-8 py-3"
                 >
                   Next Question
                 </button>
               </div>
              </>
            )}
            </div>
          </div>

          {/* Right Side Panel */}
          <div className="lg:col-span-1 space-y-6">
            {/* Live Video Feed */}
            <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/50 shadow-sm rounded-xl p-4 flex flex-col items-center relative overflow-hidden">
                <div className="absolute top-0 left-0 w-full h-1 bg-red-500"></div>
                <h3 className="text-md font-semibold mb-3 w-full text-left flex items-center text-slate-900 dark:text-white">
                  <UserCheck size={18} className="mr-2 text-red-500" />
                  Live Proctoring
                </h3>
                <div className="w-full aspect-[4/3] bg-slate-950 rounded-lg overflow-hidden relative border border-slate-200 dark:border-slate-800">
                  <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-cover transform -scale-x-100" />
                  <div className={`absolute bottom-2 left-2 bg-slate-900/80 backdrop-blur-sm px-2.5 py-1 rounded-md text-[10px] font-medium text-white flex items-center border border-slate-700/50`}>
                    {proctorMessage === 'Face Verified' ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1.5 animate-pulse"></span>
                    ) : proctorMessage.includes('unlock') ? (
                      <Lock size={12} className="mr-1.5 text-amber-500 animate-pulse" />
                    ) : (
                      <AlertTriangle size={12} className="mr-1.5 text-amber-500 animate-pulse" />
                    )}
                    {proctorMessage}
                  </div>
                </div>
                <div className="flex flex-col items-center mt-3">
                  <p className="text-xs text-slate-500 text-center">Your camera and screen are being continuously monitored by AI.</p>
                  {warnings > 0 && (
                    <div className="text-xs font-medium text-amber-600 dark:text-amber-400 mt-2 flex items-center bg-amber-500/10 px-2 py-1 rounded">
                      <AlertTriangle size={12} className="mr-1" />
                      Warnings: {warnings}/2
                    </div>
                  )}
                </div>
            </div>

            {/* Timer */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-xl p-6 flex flex-col items-center">
                <div className="flex items-center text-slate-500 dark:text-slate-400 mb-2">
                  <Clock size={16} className="mr-2" />
                  <h3 className="font-semibold text-xs uppercase tracking-wider">Time Remaining</h3>
                </div>
                <div className="text-4xl font-mono font-bold text-slate-900 dark:text-white">
                  {timeLeftStr}
                </div>
            </div>

            {/* Question Navigator */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-xl p-5">
              <h3 className="text-sm font-semibold mb-4 text-slate-900 dark:text-white">Question Palette</h3>
              <div className="grid grid-cols-4 gap-2">
                {questions.map((_, idx) => {
                  let statusClass = "bg-slate-50 dark:bg-slate-800/50 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700";
                  if (currentQuestion === idx) {
                    statusClass = "bg-primary-600 border-primary-600 text-white z-10 shadow-sm";
                  } else if (answers[idx]) {
                    statusClass = "bg-emerald-500 border-emerald-500 text-white shadow-sm";
                  }
                  
                  return (
                    <button
                      key={idx}
                      onClick={() => setCurrentQuestion(idx)}
                      className={`w-full aspect-square rounded-md flex items-center justify-center text-sm font-medium transition-colors ${statusClass}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
              <div className="mt-6 flex flex-col gap-2 text-xs text-slate-500">
                <div className="flex items-center"><div className="w-3 h-3 rounded bg-emerald-500 mr-2"></div> Answered</div>
                <div className="flex items-center"><div className="w-3 h-3 rounded bg-primary-500 mr-2"></div> Current</div>
                <div className="flex items-center"><div className="w-3 h-3 rounded bg-slate-200 dark:bg-slate-700 mr-2"></div> Unanswered</div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {submissionReceipt && (
            <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-emerald-800 dark:text-emerald-300">Examination Submitted Successfully</h2>
                <p className="text-sm text-emerald-700 dark:text-emerald-400">
                  Attempt #{submissionReceipt.id} • Status: {submissionReceipt.status} • Score: {submissionReceipt.score}/{submissionReceipt.maxScore}
                </p>
              </div>
              <button onClick={() => setSubmissionReceipt(null)} className="px-4 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded-md">Dismiss</button>
            </div>
          )}

          {eligibleExams.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Eligible Examinations</div>
                <select
                  value={selectedExamId ?? ''}
                  onChange={(e) => setSelectedExamId(parseInt(e.target.value, 10))}
                  className="mt-1 bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md px-3 py-1.5 text-sm font-semibold"
                >
                  {eligibleExams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.title} ({ex.status}) — {ex.durationMinutes} mins {ex.attemptStatus ? `[${ex.attemptStatus}]` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <button onClick={() => setShowProctoring(true)} className="btn-primary py-2 px-5 text-sm font-semibold">
                Enter Selected Exam
              </button>
            </div>
          )}

        <div className="grid lg:grid-cols-3 gap-8">
        {/* Main Content Area */}
        <div className="lg:col-span-2 space-y-8">
          
          {/* Upload Section */}
          <motion.div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-xl p-6">
            <div className="flex items-center space-x-3 mb-6 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="bg-primary-50 dark:bg-primary-900/20 p-2.5 rounded-lg text-primary-600 dark:text-primary-400 border border-primary-100 dark:border-primary-800/30">
                <Upload size={20} />
              </div>
              <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Admit Card Upload</h2>
            </div>
            
            <div className="border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/30 rounded-xl p-8 text-center transition-colors hover:border-primary-500 dark:hover:border-primary-500 hover:bg-slate-50 dark:hover:bg-slate-800">
              <input 
                type="file" 
                id="admit-card" 
                className="hidden" 
                accept="image/*,.pdf"
                onChange={handleUpload}
              />
              <label htmlFor="admit-card" className="cursor-pointer flex flex-col items-center">
                <FileText size={40} className="text-slate-400 dark:text-slate-500 mb-4" />
                <span className="text-base font-semibold text-slate-700 dark:text-slate-300 mb-1">Click to upload or drag & drop</span>
                <span className="text-sm text-slate-500 dark:text-slate-400">PDF, JPG, PNG up to 5MB</span>
              </label>
            </div>

            {ocrStatus === 'processing' && (
              <div className="mt-4 p-5 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 rounded-lg shadow-sm border border-blue-200 dark:border-blue-800">
                <div className="flex items-center space-x-3 mb-3">
                  <div className="w-5 h-5 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                  <span className="font-semibold text-sm">{preprocessingStep}</span>
                </div>
                <div className="flex flex-col space-y-2 text-xs text-blue-600 dark:text-blue-400 opacity-80 pl-8">
                  <span className={preprocessingStep.includes('OpenCV') ? 'font-semibold text-blue-700 dark:text-blue-300' : ''}>1. OpenCV Preprocessing</span>
                  <span className={preprocessingStep.includes('OCR') ? 'font-semibold text-blue-700 dark:text-blue-300' : ''}>2. OCR Pipeline Extraction</span>
                  <span className={preprocessingStep.includes('Regex') ? 'font-semibold text-blue-700 dark:text-blue-300' : ''}>3. Regex + AI Evaluation</span>
                </div>
              </div>
            )}
            
            {ocrStatus === 'error' && (
              <div className="mt-4 p-4 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded-lg flex items-center text-sm border border-red-200 dark:border-red-900/50 shadow-sm">
                <AlertTriangle className="mr-2 text-red-500" size={18} /> Failed to process document. Please try again.
              </div>
            )}

            {ocrStatus === 'done' && (
              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className={`mt-6 p-4 border rounded-xl shadow-sm ${extractedRollNo === 'Not Found' ? 'border-red-200 bg-red-50 dark:bg-red-900/20' : 'border-emerald-200 bg-emerald-50 dark:bg-emerald-900/20'}`}>
                {extractedRollNo === 'Not Found' ? (
                   <>
                    <div className="flex items-center mb-2 text-red-700 dark:text-red-400 font-semibold text-sm">
                      <AlertTriangle size={18} className="mr-2" />
                      Verification Failed
                    </div>
                    <p className="text-xs text-red-600 dark:text-red-300 leading-relaxed">We couldn't detect a valid Roll Number in the uploaded image. Ensure the image is clear and the roll number matches the required format.</p>
                   </>
                ) : (
                   <>
                    <div className="flex items-center justify-between mb-3 border-b border-emerald-200/50 dark:border-emerald-800/50 pb-2">
                      <span className="text-emerald-700 dark:text-emerald-400 font-semibold flex items-center text-sm">
                        <UserCheck size={18} className="mr-2" />
                        Verification Successful
                      </span>
                      <span className="text-xs font-bold text-emerald-600 dark:text-emerald-500 bg-emerald-100 dark:bg-emerald-900/40 px-2 py-0.5 rounded-md">Verified (OCR)</span>
                    </div>
                    <div className="text-sm text-slate-700 dark:text-slate-300 space-y-1.5">
                      <p><strong className="text-slate-900 dark:text-white">Name:</strong> {studentName}</p>
                      <p><strong className="text-slate-900 dark:text-white">Extracted Roll No:</strong> <span className="font-mono bg-emerald-100 dark:bg-emerald-900/30 px-1.5 rounded text-emerald-700 dark:text-emerald-300">{extractedRollNo}</span></p>
                      <p><strong className="text-slate-900 dark:text-white">Exam:</strong> Advanced Algorithms</p>
                      <div className="mt-3 pt-3 border-t border-emerald-200/50 dark:border-emerald-800/50">
                        <p className="font-medium text-emerald-800 dark:text-emerald-300 mb-1">Assigned Examination Venue:</p>
                        <p><strong className="text-slate-900 dark:text-white">Floor:</strong> {seatingDetails.floor} {seatingDetails.floor > 2 ? '(Elevator B)' : '(Stairs A)'}</p>
                        <p><strong className="text-slate-900 dark:text-white">Classroom:</strong> {seatingDetails.block} - {seatingDetails.hall}</p>
                      </div>
                    </div>
                   </>
                )}
              </motion.div>
            )}
          </motion.div>

          {/* Seat Finder */}
          <motion.div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-xl p-6">
            <div className="flex items-center space-x-3 mb-6 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="bg-indigo-50 dark:bg-indigo-900/20 p-2.5 rounded-lg text-indigo-600 dark:text-indigo-400 border border-indigo-100 dark:border-indigo-800/30">
                <MapPin size={20} />
              </div>
              <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Seat Navigation</h2>
            </div>
            
            <div className="bg-slate-50 dark:bg-slate-950 rounded-xl h-64 flex items-center justify-center border border-slate-200 dark:border-slate-800 overflow-hidden relative">
              <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-indigo-100/50 via-slate-50 to-slate-50 dark:from-indigo-900/10 dark:via-slate-950 dark:to-slate-950"></div>
              <div className="text-center z-10 p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm">
                <MapPin size={32} className="text-indigo-600 dark:text-indigo-400 mx-auto mb-3" />
                <h3 className="font-bold text-lg text-slate-900 dark:text-white mb-1">{seatingDetails.block} - {seatingDetails.hall}</h3>
                <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Row {seatingDetails.row}, Seat {seatingDetails.col}</p>
                <button onClick={() => setShow3DMap(true)} className="mt-5 btn-secondary text-sm px-6 py-2">Open 3D Map</button>
              </div>
            </div>
          </motion.div>
        </div>

        {/* Sidebar */}
        <div className="space-y-8">
          {/* Smart Arrival */}
          <div className="bg-primary-600 text-white rounded-xl shadow-sm p-6 relative overflow-hidden">
            <div className="absolute top-0 right-0 p-8 opacity-10">
              <Clock size={100} />
            </div>
            <div className="relative z-10">
              <div className="flex items-center space-x-2 mb-4">
                <Clock size={20} />
                <h3 className="font-semibold text-primary-50">Smart Arrival</h3>
              </div>
              <div className="text-3xl font-bold mb-2 tracking-tight">08:45 AM</div>
              <p className="text-primary-100 text-sm mb-6 leading-relaxed">Recommended arrival time based on current traffic and queue length.</p>
              <div className="bg-primary-700/50 border border-primary-500 p-3 rounded-lg text-sm flex justify-between items-center font-medium">
                <span>Traffic: Light</span>
                <span>Queue: 15 mins</span>
              </div>
            </div>
          </div>

          {/* AI Assistant */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-xl overflow-hidden flex flex-col h-[400px]">
            <div className="bg-slate-50 dark:bg-slate-900/50 p-4 border-b border-slate-200 dark:border-slate-800 flex items-center space-x-3">
              <div className="bg-primary-100 dark:bg-primary-900/30 p-2 rounded-md">
                <Bot size={20} className="text-primary-600 dark:text-primary-400" />
              </div>
              <h3 className="font-semibold text-slate-900 dark:text-white">AI Assistant</h3>
            </div>
            <div className="flex-grow p-4 overflow-y-auto space-y-4 text-sm bg-white dark:bg-slate-900">
              {messages.map((msg, idx) => (
                <div key={idx} className={msg.role === 'bot' 
                  ? "bg-white dark:bg-slate-800 p-3 rounded-lg rounded-tl-none border border-slate-200 dark:border-slate-700 max-w-[80%]"
                  : "bg-primary-500 text-white p-3 rounded-lg rounded-tr-none ml-auto max-w-[80%]"
                }>
                  {msg.text}
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>
            <form onSubmit={handleSendMessage} className="p-3 bg-white dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700 flex space-x-2">
              <input 
                type="text" 
                placeholder="Ask anything..." 
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                className="w-full bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-4 py-2 text-sm focus:outline-none focus:border-primary-500" 
              />
              <button type="submit" className="btn-primary px-4 py-1.5 text-sm">Send</button>
            </form>
          </div>
        </div>
      </div>
      </div>
      )}
      {show3DMap && <SeatMap3D targetRow={seatingDetails.row} targetCol={seatingDetails.col} onClose={() => setShow3DMap(false)} />}
      {showProctoring && <ProctoringSetup 
        onComplete={async (stream) => { 
          setMediaStream(stream);
          setShowProctoring(false); 
          sessionStorage.removeItem('show_proctoring');
          sessionStorage.removeItem('proctoring_step');

          if (selectedExamId) {
            try {
              const data = await apiRequest(`/api/student/examinations/${selectedExamId}/attempts`, {
                method: 'POST'
              });
              if (data?.attempt) {
                setActiveAttemptId(data.attempt.id);
                if (data.attempt.expiresAt) {
                  setAttemptExpiresAt(new Date(data.attempt.expiresAt).getTime());
                } else if (typeof data.attempt.remainingSeconds === 'number') {
                  setAttemptExpiresAt(Date.now() + data.attempt.remainingSeconds * 1000);
                }
              }
              if (Array.isArray(data?.questions) && data.questions.length > 0) {
                const mappedQs = data.questions.map((q: { id: number; questionText: string; options: string[] }) => ({
                  id: q.id,
                  text: q.questionText,
                  options: Array.isArray(q.options) ? q.options : []
                }));
                setQuestions(mappedQs);
                if (Array.isArray(data?.answers)) {
                  const restored: Record<number, string> = {};
                  data.answers.forEach((a: { questionId: number; answerData?: { selected?: string } }) => {
                    const qIdx = mappedQs.findIndex((mq: { id: number }) => mq.id === a.questionId);
                    if (qIdx !== -1 && a.answerData?.selected) {
                      restored[qIdx] = a.answerData.selected;
                    }
                  });
                  setAnswers(restored);
                }
              }
            } catch (err) {
              console.error('Failed to initialize server attempt:', err);
            }
          }

          setExamStarted(true);
          if (window.electronAPI) {
            window.electronAPI.startExam();
          }
        }} 
        onClose={() => {
          setShowProctoring(false);
          sessionStorage.removeItem('show_proctoring');
          sessionStorage.removeItem('proctoring_step');
        }}
      />}

      <AnimatePresence>
        {show360Toast && (
          <motion.div 
            initial={{ opacity: 0, x: 50, y: 50 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            exit={{ opacity: 0, x: 50, y: 50, scale: 0.9 }}
            className="fixed bottom-6 right-6 z-[400] bg-white dark:bg-slate-900 border-2 border-indigo-500 shadow-2xl rounded-2xl p-5 max-w-sm"
          >
            <div className="flex items-start justify-between">
              <div className="flex items-center space-x-3 mb-2">
                <div className="bg-indigo-100 dark:bg-indigo-900/30 p-2 rounded-full text-indigo-600 dark:text-indigo-400">
                  <Smartphone size={24} className="animate-pulse" />
                </div>
                <h3 className="font-bold text-slate-900 dark:text-white">Security Scan Required</h3>
              </div>
              <button onClick={() => setShow360Toast(false)} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300">
                <X size={20} />
              </button>
            </div>
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400 mt-2">
              Please pick up your laptop or camera and perform a slow 360° scan of your room to verify your surroundings. Our AI is recording this.
            </p>
            <div className="mt-4 flex gap-3">
              <button onClick={() => setShow360Toast(false)} className="flex-1 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg font-semibold text-sm transition-colors">
                I am scanning now
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
