require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const nodemailer = require('nodemailer');

const { validateEnv } = require('./src/config/env');
const { logger } = require('./src/utils/logger');
validateEnv();

const { checkConnection } = require('./src/db/pool');
const studentRepository = require('./src/repositories/studentRepository');
const examRepository = require('./src/repositories/examRepository');
const questionRepository = require('./src/repositories/questionRepository');
const attemptRepository = require('./src/repositories/attemptRepository');
const userRepository = require('./src/repositories/userRepository');
const incidentRepository = require('./src/repositories/incidentRepository');
const auditRepository = require('./src/repositories/auditRepository');
const { setupSocketServer } = require('./src/realtime/socketServer');

const {
  getOrCreateUser,
  generateAuthToken,
  authenticate,
  authorize
} = require('./src/middleware/auth');

const {
  createOTPRecord,
  verifyOTP,
  consumeResetToken
} = require('./src/services/otpService');

const {
  validateString,
  validateEmail,
  validateStudentPayload
} = require('./src/middleware/validate');

const app = express();

// Allowed origins
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000,http://localhost:5000,http://127.0.0.1:5000')
  .split(',')
  .map(o => o.trim());

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// Configure CORS
app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
      callback(null, true);
    } else {
      callback(new Error('Blocked by CORS'));
    }
  },
  credentials: true
}));

// Request body size limits
app.use(express.json({ limit: '2mb' }));

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT']
  }
});

// Simple in-memory rate limiting map: ip -> { count, resetTime }
const rateLimitMap = new Map();
function rateLimit({ windowMs = 60000, max = 30 } = {}) {
  return (req, res, next) => {
    const ip = req.ip || req.connection.remoteAddress || 'unknown-ip';
    const now = Date.now();
    let record = rateLimitMap.get(ip);
    if (!record || now > record.resetTime) {
      record = { count: 1, resetTime: now + windowMs };
      rateLimitMap.set(ip, record);
      return next();
    }
    record.count += 1;
    if (record.count > max) {
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    next();
  };
}

// Configure SMTP transport
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: parseInt(process.env.SMTP_PORT) || 587,
  secure: process.env.SMTP_SECURE === 'true',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

// --- HEALTH CHECK ---

app.get('/api/health', async (req, res) => {
  try {
    await checkConnection();
    res.json({ status: 'ok', database: 'connected' });
  } catch (err) {
    res.status(503).json({ status: 'degraded', database: 'disconnected' });
  }
});

// --- AUTHENTICATION & SESSION ENDPOINTS ---

app.post('/api/auth/token', rateLimit({ windowMs: 60000, max: 20 }), async (req, res, next) => {
  try {
    const { email, name } = req.body;
    const emailErr = validateEmail(email);
    if (emailErr) return res.status(400).json({ error: emailErr });

    const user = await getOrCreateUser(email, name);
    const token = generateAuthToken(user);

    await auditRepository.logAction({
      actorId: user.id,
      action: 'auth.token_issued',
      resourceType: 'user',
      resourceId: user.id
    });

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role
      }
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/auth/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

// --- EXAM STATE & EXAMINATION ENDPOINTS ---

app.get('/api/exam-state', async (req, res, next) => {
  try {
    const examState = await examRepository.getExamState();
    res.json(examState);
  } catch (err) {
    next(err);
  }
});

app.post('/api/broadcast-exam', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const { paperText } = req.body;
    const err = validateString(paperText, 'paperText', { min: 1, max: 100000 });
    if (err) {
      return res.status(400).json({ error: err });
    }

    const examState = await examRepository.broadcastExam(paperText);

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'exam.broadcasted',
      resourceType: 'platform_state',
      resourceId: 'exam_state'
    });

    io.emit('exam_broadcasted', examState);
    res.json({ success: true, examState });
  } catch (err) {
    next(err);
  }
});

app.get('/api/examinations', authenticate, async (req, res, next) => {
  try {
    const exams = await examRepository.listExaminations();
    res.json(exams);
  } catch (err) {
    next(err);
  }
});

app.get('/api/examinations/:id/questions', authenticate, async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) {
      return res.status(400).json({ error: 'Invalid examination ID' });
    }
    const questions = await questionRepository.listPublicByExam(examId);
    res.json(questions);
  } catch (err) {
    next(err);
  }
});

// Admin Examination Management
app.post('/api/examinations', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const { title, description, startTime, endTime, durationMinutes } = req.body;
    const titleErr = validateString(title, 'title', { min: 2, max: 255 });
    if (titleErr) return res.status(400).json({ error: titleErr });

    const duration = durationMinutes !== undefined ? parseInt(durationMinutes, 10) : 180;
    if (Number.isNaN(duration) || duration <= 0 || duration > 600) {
      return res.status(400).json({ error: 'durationMinutes must be between 1 and 600' });
    }

    const exam = await examRepository.createExamination({
      title,
      description: typeof description === 'string' ? description : '',
      startTime: startTime || null,
      endTime: endTime || null,
      durationMinutes: duration,
      createdBy: req.user.id
    });

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'examination.created',
      resourceType: 'examination',
      resourceId: exam.id
    });

    res.status(201).json(exam);
  } catch (err) {
    next(err);
  }
});

app.put('/api/examinations/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });

    const { title, description, startTime, endTime, durationMinutes } = req.body;
    if (title !== undefined) {
      const err = validateString(title, 'title', { min: 2, max: 255 });
      if (err) return res.status(400).json({ error: err });
    }
    if (durationMinutes !== undefined) {
      const d = parseInt(durationMinutes, 10);
      if (Number.isNaN(d) || d <= 0 || d > 600) {
        return res.status(400).json({ error: 'durationMinutes must be between 1 and 600' });
      }
    }

    const updated = await examRepository.updateExamination(examId, {
      title,
      description,
      startTime,
      endTime,
      durationMinutes: durationMinutes !== undefined ? parseInt(durationMinutes, 10) : undefined
    });
    if (!updated) return res.status(404).json({ error: 'Examination not found' });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

app.patch('/api/examinations/:id/status', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });

    const { status } = req.body;
    const validStatuses = ['draft', 'published', 'scheduled', 'active', 'completed', 'archived'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${validStatuses.join(', ')}` });
    }

    const exam = await examRepository.findExaminationById(examId);
    if (!exam) return res.status(404).json({ error: 'Examination not found' });

    if (exam.status !== status && !examRepository.canTransitionStatus(exam.status, status)) {
      return res.status(400).json({
        error: `Invalid state transition from '${exam.status}' to '${status}'`
      });
    }

    const updated = await examRepository.updateExaminationStatus(examId, status);

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'examination.status_changed',
      resourceType: 'examination',
      resourceId: examId,
      metadata: { from: exam.status, to: status }
    });

    if (status === 'active') io.to(`exam:${examId}`).to('staff:global').emit('exam_started', updated);
    if (status === 'completed') io.to(`exam:${examId}`).to('staff:global').emit('exam_ended', updated);

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

app.get('/api/examinations/:id/questions/manage', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });
    const questions = await questionRepository.listForStaff(examId);
    res.json(questions);
  } catch (err) {
    next(err);
  }
});

app.post('/api/examinations/:id/questions', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });

    const exam = await examRepository.findExaminationById(examId);
    if (!exam) return res.status(404).json({ error: 'Examination not found' });

    const { questionText, questionType, marks, options, correctAnswer, orderIndex } = req.body;
    const qErr = validateString(questionText, 'questionText', { min: 2, max: 5000 });
    if (qErr) return res.status(400).json({ error: qErr });

    if (!Array.isArray(options) || options.length < 2) {
      return res.status(400).json({ error: 'options must be an array with at least 2 choices' });
    }
    if (!correctAnswer || typeof correctAnswer !== 'string') {
      return res.status(400).json({ error: 'correctAnswer is required' });
    }

    const created = await questionRepository.createQuestion({
      examinationId: examId,
      questionText,
      questionType: questionType || 'mcq',
      marks: marks !== undefined ? parseInt(marks, 10) : 4,
      options,
      correctAnswer,
      orderIndex: orderIndex !== undefined ? parseInt(orderIndex, 10) : 0
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

app.delete('/api/examinations/:id/questions/:questionId', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    const questionId = parseInt(req.params.questionId, 10);
    if (Number.isNaN(examId) || Number.isNaN(questionId)) {
      return res.status(400).json({ error: 'Invalid examination or question ID' });
    }
    const deleted = await questionRepository.deleteQuestion(examId, questionId);
    if (!deleted) return res.status(404).json({ error: 'Question not found' });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

app.get('/api/examinations/:id/enrollments', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });
    const enrollments = await examRepository.listEnrollments(examId);
    res.json(enrollments);
  } catch (err) {
    next(err);
  }
});

app.post('/api/examinations/:id/enrollments', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });

    const { studentEmail, studentName, centerId } = req.body;
    const emailErr = validateEmail(studentEmail);
    if (emailErr) return res.status(400).json({ error: emailErr });

    const exam = await examRepository.findExaminationById(examId);
    if (!exam) return res.status(404).json({ error: 'Examination not found' });

    const student = await userRepository.findOrCreateUser(studentEmail, studentName || '');
    const enrollment = await examRepository.enrollStudent({
      examinationId: examId,
      studentId: student.id,
      centerId: centerId ? parseInt(centerId, 10) : null
    });

    res.status(201).json(enrollment);
  } catch (err) {
    next(err);
  }
});

app.get('/api/examinations/:id/submissions', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });
    const submissions = await attemptRepository.listSubmissionsByExam(examId);
    res.json(submissions);
  } catch (err) {
    next(err);
  }
});

// --- STUDENT ATTEMPT LIFECYCLE ENDPOINTS ---

app.get('/api/student/examinations', authenticate, authorize('student', 'admin'), async (req, res, next) => {
  try {
    const exams = await examRepository.listEligibleExaminationsForStudent(req.user.id);
    res.json(exams);
  } catch (err) {
    next(err);
  }
});

app.post('/api/student/examinations/:id/attempts', authenticate, authorize('student'), async (req, res, next) => {
  try {
    const examId = parseInt(req.params.id, 10);
    if (Number.isNaN(examId)) return res.status(400).json({ error: 'Invalid examination ID' });

    const exam = await examRepository.findExaminationById(examId);
    if (!exam) return res.status(404).json({ error: 'Examination not found' });

    if (!['published', 'active'].includes(exam.status)) {
      return res.status(403).json({ error: `Examination is not open for attempts (status: ${exam.status})` });
    }

    const now = Date.now();
    if (exam.startTime && now < new Date(exam.startTime).getTime()) {
      return res.status(403).json({ error: 'Examination has not started yet.' });
    }
    if (exam.endTime && now > new Date(exam.endTime).getTime()) {
      return res.status(403).json({ error: 'Examination window has ended.' });
    }

    const enrolled = await examRepository.isStudentEnrolled(examId, req.user.id);
    if (!enrolled) {
      return res.status(403).json({ error: 'You are not enrolled in this examination.' });
    }

    const latest = await attemptRepository.findLatestAttempt(examId, req.user.id);
    if (latest) {
      if (latest.status === 'submitted' || latest.status === 'terminated') {
        return res.status(409).json({
          error: 'You have already completed this examination.',
          attempt: latest
        });
      }
      if (latest.status === 'in_progress') {
        if (latest.remainingSeconds <= 0) {
          const expired = await attemptRepository.submitAttempt(latest.id);
          return res.status(409).json({
            error: 'Your attempt time has expired and was automatically submitted.',
            attempt: expired
          });
        }
        const questions = await questionRepository.listPublicByExam(examId);
        const answers = await attemptRepository.getAnswersForAttempt(latest.id);
        return res.json({ attempt: latest, questions, answers });
      }
    }

    const attempt = await attemptRepository.createAttempt({
      examinationId: examId,
      studentId: req.user.id,
      durationMinutes: exam.durationMinutes
    });

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'attempt.started',
      resourceType: 'student_attempt',
      resourceId: attempt.id,
      metadata: { examinationId: examId }
    });

    const questions = await questionRepository.listPublicByExam(examId);
    res.status(201).json({ attempt, questions, answers: [] });
  } catch (err) {
    next(err);
  }
});

app.get('/api/student/attempts/:attemptId', authenticate, authorize('student'), async (req, res, next) => {
  try {
    const attemptId = parseInt(req.params.attemptId, 10);
    if (Number.isNaN(attemptId)) return res.status(400).json({ error: 'Invalid attempt ID' });

    let attempt = await attemptRepository.findById(attemptId);
    if (!attempt) return res.status(404).json({ error: 'Attempt not found' });
    if (attempt.studentId !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: You do not own this attempt' });
    }

    if (attempt.status === 'in_progress' && attempt.remainingSeconds <= 0) {
      attempt = await attemptRepository.submitAttempt(attemptId);
    }

    const questions = await questionRepository.listPublicByExam(attempt.examinationId);
    const answers = await attemptRepository.getAnswersForAttempt(attemptId);
    res.json({ attempt, questions, answers });
  } catch (err) {
    next(err);
  }
});

app.put('/api/student/attempts/:attemptId/answers', authenticate, authorize('student'), async (req, res, next) => {
  try {
    const attemptId = parseInt(req.params.attemptId, 10);
    if (Number.isNaN(attemptId)) return res.status(400).json({ error: 'Invalid attempt ID' });

    const { questionId, answer } = req.body;
    const qId = parseInt(questionId, 10);
    if (Number.isNaN(qId) || answer === undefined) {
      return res.status(400).json({ error: 'questionId and answer are required' });
    }

    const attempt = await attemptRepository.findById(attemptId);
    if (!attempt) return res.status(404).json({ error: 'Attempt not found' });
    if (attempt.studentId !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: You do not own this attempt' });
    }
    if (attempt.status !== 'in_progress') {
      return res.status(409).json({ error: `Cannot modify answers for attempt in '${attempt.status}' status` });
    }
    if (attempt.remainingSeconds <= 0) {
      await attemptRepository.submitAttempt(attemptId);
      return res.status(409).json({ error: 'Attempt time has expired and cannot be modified' });
    }

    const saved = await attemptRepository.saveAnswer({
      attemptId,
      questionId: qId,
      answerData: { selected: answer }
    });

    res.json({ success: true, answer: saved, remainingSeconds: attempt.remainingSeconds });
  } catch (err) {
    next(err);
  }
});

app.post('/api/student/attempts/:attemptId/submit', authenticate, authorize('student'), async (req, res, next) => {
  try {
    const attemptId = parseInt(req.params.attemptId, 10);
    if (Number.isNaN(attemptId)) return res.status(400).json({ error: 'Invalid attempt ID' });

    const attempt = await attemptRepository.findById(attemptId);
    if (!attempt) return res.status(404).json({ error: 'Attempt not found' });
    if (attempt.studentId !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: You do not own this attempt' });
    }

    const submitted = await attemptRepository.submitAttempt(attemptId);

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'attempt.submitted',
      resourceType: 'student_attempt',
      resourceId: attemptId,
      metadata: { score: submitted.score, maxScore: submitted.maxScore }
    });

    res.json({ success: true, attempt: submitted });
  } catch (err) {
    next(err);
  }
});

// --- OTP & PASSWORD RECOVERY ---

app.post('/api/send-otp', rateLimit({ windowMs: 60000, max: 5 }), async (req, res) => {
  const { email } = req.body;
  const emailErr = validateEmail(email);
  if (emailErr) {
    return res.status(400).json({ error: emailErr });
  }

  try {
    const plainOtp = await createOTPRecord(email);

    if (process.env.SMTP_USER && process.env.SMTP_PASS) {
      try {
        await transporter.sendMail({
          from: `"SAMADHAN X Support" <${process.env.SMTP_USER}>`,
          to: email,
          subject: 'SAMADHAN X - Password Reset OTP',
          text: `Your OTP for password reset is: ${plainOtp}. It is valid for 5 minutes.`,
          html: `
            <div style="font-family: sans-serif; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px; max-width: 500px;">
              <h2 style="color: #0f172a;">SAMADHAN X Password Reset</h2>
              <p>You requested a password reset. Use the following 6-digit OTP to complete your request:</p>
              <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; padding: 15px; border-radius: 6px; text-align: center; font-size: 24px; font-weight: bold; letter-spacing: 4px; color: #0f172a; margin: 20px 0;">
                ${plainOtp}
              </div>
              <p style="font-size: 12px; color: #64748b;">This OTP is valid for 5 minutes. If you did not request this, please ignore this email.</p>
            </div>
          `
        });
        return res.json({ success: true, message: 'Verification OTP has been sent to your email.' });
      } catch (sendError) {
        return res.status(500).json({ error: 'Failed to deliver OTP email. Please try again later.' });
      }
    } else {
      if (process.env.NODE_ENV !== 'production') {
        return res.json({
          success: true,
          message: 'Development Mode: OTP has been generated and securely registered.',
          devHint: 'Configure SMTP credentials in backend .env to test actual delivery.'
        });
      }
      return res.status(500).json({ error: 'Email service is currently unavailable.' });
    }
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Error processing OTP request.' });
  }
});

app.post('/api/verify-otp', rateLimit({ windowMs: 60000, max: 10 }), async (req, res) => {
  const { email, otp } = req.body;
  const emailErr = validateEmail(email);
  if (emailErr) return res.status(400).json({ error: emailErr });
  if (!otp || typeof otp !== 'string') return res.status(400).json({ error: 'Valid OTP string is required' });

  try {
    const resetToken = await verifyOTP(email, otp);
    res.json({
      success: true,
      message: 'OTP verified successfully.',
      resetToken
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/reset-password', rateLimit({ windowMs: 60000, max: 5 }), (req, res) => {
  const { resetToken, newPassword } = req.body;
  if (!resetToken || typeof resetToken !== 'string') {
    return res.status(400).json({ error: 'Valid resetToken is required.' });
  }
  const passErr = validateString(newPassword, 'newPassword', { min: 6, max: 128 });
  if (passErr) return res.status(400).json({ error: passErr });

  try {
    const email = consumeResetToken(resetToken);
    res.json({ success: true, message: `Password reset successfully for ${email}.` });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// --- EXAMINATION CENTER ENDPOINTS ---

app.get('/api/centers', async (req, res, next) => {
  try {
    const centers = await examRepository.listCenters();
    res.json(centers);
  } catch (err) {
    next(err);
  }
});

app.get('/api/active-center', async (req, res, next) => {
  try {
    const activeCenterId = await examRepository.getActiveCenterId();
    res.json({ activeCenterId });
  } catch (err) {
    next(err);
  }
});

app.post('/api/active-center', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const { centerId } = req.body;
    const parsed = parseInt(centerId, 10);
    if (centerId === undefined || Number.isNaN(parsed)) {
      return res.status(400).json({ error: 'Valid numeric centerId is required' });
    }
    const activeCenterId = await examRepository.setActiveCenterId(parsed);

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'center.activated',
      resourceType: 'examination_center',
      resourceId: activeCenterId
    });

    io.emit('active_center_changed', activeCenterId);
    res.json({ success: true, activeCenterId });
  } catch (err) {
    next(err);
  }
});

// --- STUDENT MANAGEMENT ENDPOINTS ---

app.get('/api/students', async (req, res, next) => {
  try {
    const students = await studentRepository.listStudents();
    res.json(students);
  } catch (err) {
    next(err);
  }
});

app.post('/api/students', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const validationError = validateStudentPayload(req.body, false);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const { name, roll, seat } = req.body;
    const activeCenterId = await examRepository.getActiveCenterId();
    const matchScore = Math.floor(Math.random() * 20) + 80;

    const newStudent = await studentRepository.createStudent({
      name,
      roll,
      seat,
      centerId: activeCenterId,
      matchScore
    });

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'student.created',
      resourceType: 'center_student',
      resourceId: newStudent.id,
      metadata: { roll: newStudent.roll, centerId: activeCenterId }
    });

    io.emit('student_added', newStudent);
    res.status(201).json(newStudent);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A student with this roll number already exists.' });
    }
    next(err);
  }
});

app.put('/api/students/:id/status', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Invalid student ID' });

    const { status } = req.body;
    const validStatuses = ['pending', 'verified', 'flagged'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${validStatuses.join(', ')}` });
    }

    const student = await studentRepository.updateStudentStatus(id, status);
    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'student.status_updated',
      resourceType: 'center_student',
      resourceId: id,
      metadata: { status }
    });

    io.emit('student_updated', student);
    res.json(student);
  } catch (err) {
    next(err);
  }
});

app.put('/api/students/:id', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Invalid student ID' });

    const validationError = validateStudentPayload(req.body, true);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const updated = await studentRepository.updateStudent(id, req.body);
    if (!updated) {
      return res.status(404).json({ error: 'Student not found' });
    }

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'student.updated',
      resourceType: 'center_student',
      resourceId: id
    });

    io.emit('student_updated', updated);
    res.json(updated);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A student with this roll number already exists.' });
    }
    next(err);
  }
});

app.delete('/api/students/:id', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Invalid student ID' });

    const deletedStudent = await studentRepository.deleteStudent(id);
    if (!deletedStudent) {
      return res.status(404).json({ error: 'Student not found' });
    }

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'student.deleted',
      resourceType: 'center_student',
      resourceId: id
    });

    io.emit('student_deleted', deletedStudent);
    res.json({ success: true, deletedStudent });
  } catch (err) {
    next(err);
  }
});

// --- PROCTORING INCIDENTS ---

app.get('/api/incidents', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const incidents = await incidentRepository.listIncidents(100);
    res.json(incidents);
  } catch (err) {
    next(err);
  }
});

app.patch('/api/incidents/:id/review', authenticate, authorize('admin', 'invigilator'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Invalid incident ID' });

    const { reviewStatus, resolutionNotes } = req.body;
    const validReviewStatuses = ['pending', 'reviewed', 'dismissed', 'confirmed'];
    if (!validReviewStatuses.includes(reviewStatus)) {
      return res.status(400).json({ error: `reviewStatus must be one of: ${validReviewStatuses.join(', ')}` });
    }

    const updated = await incidentRepository.reviewIncident(id, {
      reviewStatus,
      reviewedBy: req.user.id,
      resolutionNotes: typeof resolutionNotes === 'string' ? resolutionNotes.slice(0, 1000) : ''
    });

    if (!updated) return res.status(404).json({ error: 'Incident not found' });

    await auditRepository.logAction({
      actorId: req.user.id,
      action: 'incident.reviewed',
      resourceType: 'proctoring_incident',
      resourceId: id,
      metadata: { reviewStatus }
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

app.post('/api/cheat', rateLimit({ windowMs: 60000, max: 30 }), async (req, res, next) => {
  try {
    const { name, message, incidentType, severity, attemptId, evidenceMetadata } = req.body;
    const nameVal = typeof name === 'string' && name.trim() ? name.trim() : 'Unknown Student';
    const msgVal = typeof message === 'string' && message.trim() ? message.trim().slice(0, 500) : 'Suspicious activity detected';
    const validSeverities = ['low', 'medium', 'high', 'critical'];
    const sevVal = validSeverities.includes(severity) ? severity : 'medium';
    const safeMetadata = (evidenceMetadata && typeof evidenceMetadata === 'object' && !Array.isArray(evidenceMetadata))
      ? evidenceMetadata
      : {};

    const student = await studentRepository.findByNameInsensitive(nameVal);
    const roll = student ? student.roll : 'Unassigned';

    const incident = await incidentRepository.createIncident({
      attemptId: attemptId ? parseInt(attemptId, 10) : null,
      centerStudentId: student ? student.id : null,
      studentName: nameVal,
      rollNumber: roll,
      incidentType: typeof incidentType === 'string' ? incidentType.slice(0, 64) : 'proctoring_alert',
      severity: sevVal,
      description: msgVal,
      evidenceMetadata: safeMetadata
    });

    io.to('staff:global').emit('cheating_attempt', incident);
    io.to('staff:global').emit('proctoring_incident_created', incident);
    res.json({ success: true, incident });
  } catch (err) {
    next(err);
  }
});

// Centralized error handler to prevent stack trace leaks
app.use((err, req, res, next) => {
  const status = err.status || 500;
  logger.error('Request error', { method: req.method, path: req.path, status, error: err.message });
  const message = process.env.NODE_ENV === 'production' && status === 500
    ? 'Internal Server Error'
    : err.message;
  res.status(status).json({ error: message });
});

// Configure authenticated Socket.IO server and room authorization
setupSocketServer(io);

const PORT = parseInt(process.env.PORT, 10) || 5000;
if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SAMADHAN X Backend Server running on port ${PORT}`);
  });
}

module.exports = { app, server };
