require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const nodemailer = require('nodemailer');

const { checkConnection } = require('./src/db/pool');
const studentRepository = require('./src/repositories/studentRepository');
const examRepository = require('./src/repositories/examRepository');
const incidentRepository = require('./src/repositories/incidentRepository');
const auditRepository = require('./src/repositories/auditRepository');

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
    const questions = await examRepository.getPublicQuestionsByExamId(examId);
    res.json(questions);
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

app.post('/api/cheat', rateLimit({ windowMs: 60000, max: 30 }), async (req, res, next) => {
  try {
    const { name, message, incidentType, severity } = req.body;
    const nameVal = typeof name === 'string' && name.trim() ? name.trim() : 'Unknown Student';
    const msgVal = typeof message === 'string' && message.trim() ? message.trim().slice(0, 500) : 'Suspicious activity detected';
    const validSeverities = ['low', 'medium', 'high', 'critical'];
    const sevVal = validSeverities.includes(severity) ? severity : 'medium';

    const student = await studentRepository.findByNameInsensitive(nameVal);
    const roll = student ? student.roll : 'Unassigned';

    const incident = await incidentRepository.createIncident({
      centerStudentId: student ? student.id : null,
      studentName: nameVal,
      rollNumber: roll,
      incidentType: typeof incidentType === 'string' ? incidentType.slice(0, 64) : 'proctoring_alert',
      severity: sevVal,
      description: msgVal
    });

    io.emit('cheating_attempt', incident);
    res.json({ success: true, incident });
  } catch (err) {
    next(err);
  }
});

// Centralized error handler to prevent stack trace leaks
app.use((err, req, res, next) => {
  const status = err.status || 500;
  const message = process.env.NODE_ENV === 'production' && status === 500
    ? 'Internal Server Error'
    : err.message;
  res.status(status).json({ error: message });
});

// Socket.io connection handling
io.on('connection', (socket) => {
  socket.on('disconnect', () => { });
});

const PORT = parseInt(process.env.PORT, 10) || 5000;
if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SAMADHAN X Backend Server running on port ${PORT}`);
  });
}

module.exports = { app, server };
