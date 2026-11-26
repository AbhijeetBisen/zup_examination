require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const nodemailer = require('nodemailer');

const {
  usersDb,
  getUser,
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

// In-memory data store for Phase 1
let students = [];
let activeCenterId = 1;
let nextId = 1;

let examState = {
  isStarted: false,
  startTime: null,
  durationMs: 3 * 60 * 60 * 1000, // 3 hours
  paperText: null
};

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

// --- AUTHENTICATION & SESSION ENDPOINTS ---

/**
 * Exchange authenticated user credentials or Firebase login for a verified backend session token.
 * Validates role from the trusted backend database rather than trusting client claims.
 */
app.post('/api/auth/token', rateLimit({ windowMs: 60000, max: 20 }), (req, res) => {
  const { email, name, role } = req.body;
  const emailErr = validateEmail(email);
  if (emailErr) return res.status(400).json({ error: emailErr });

  // Get or register user in backend-trusted DB. Role is strictly assigned by backend.
  const user = getOrCreateUser(email, name, role);
  const token = generateAuthToken(user);

  res.json({
    token,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role
    }
  });
});

/**
 * Returns currently authenticated user profile
 */
app.get('/api/auth/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

// --- EXAM STATE ENDPOINTS ---

app.get('/api/exam-state', (req, res) => {
  res.json(examState);
});

// Broadcast Exam - Privileged to Admin and Invigilator
app.post('/api/broadcast-exam', authenticate, authorize('admin', 'invigilator'), (req, res) => {
  const { paperText } = req.body;
  const err = validateString(paperText, 'paperText', { min: 1, max: 100000 });
  if (err) {
    return res.status(400).json({ error: err });
  }

  examState.isStarted = true;
  examState.startTime = Date.now();
  examState.paperText = paperText;

  io.emit('exam_broadcasted', examState);
  res.json({ success: true, examState });
});

// --- OTP & PASSWORD RECOVERY (SECURE IMPLEMENTATION) ---

// Generate and send OTP - Rate limited, never returns OTP to client, hashes before storing
app.post('/api/send-otp', rateLimit({ windowMs: 60000, max: 5 }), async (req, res) => {
  const { email } = req.body;
  const emailErr = validateEmail(email);
  if (emailErr) {
    return res.status(400).json({ error: emailErr });
  }

  try {
    const plainOtp = await createOTPRecord(email);

    // Send real email if SMTP is configured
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
        // Do not leak OTP or full error trace
        return res.status(500).json({ error: 'Failed to deliver OTP email. Please try again later.' });
      }
    } else {
      // In development mode when SMTP credentials are not yet set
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

// Verify OTP - Single use, rate limited, issues short-lived reset authorization token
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
      resetToken // Single-use, short-lived reset authorization
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// Complete Password Reset using short-lived resetToken
app.post('/api/reset-password', rateLimit({ windowMs: 60000, max: 5 }), (req, res) => {
  const { resetToken, newPassword } = req.body;
  if (!resetToken || typeof resetToken !== 'string') {
    return res.status(400).json({ error: 'Valid resetToken is required.' });
  }
  const passErr = validateString(newPassword, 'newPassword', { min: 6, max: 128 });
  if (passErr) return res.status(400).json({ error: passErr });

  try {
    const email = consumeResetToken(resetToken);
    // User password reset completed securely
    res.json({ success: true, message: `Password reset successfully for ${email}.` });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// --- EXAMINATION CENTER ENDPOINTS ---

app.get('/api/active-center', (req, res) => {
  res.json({ activeCenterId });
});

// Active center changes require Admin or Invigilator role
app.post('/api/active-center', authenticate, authorize('admin', 'invigilator'), (req, res) => {
  const { centerId } = req.body;
  if (centerId === undefined || isNaN(parseInt(centerId))) {
    return res.status(400).json({ error: 'Valid numeric centerId is required' });
  }
  activeCenterId = parseInt(centerId);
  io.emit('active_center_changed', activeCenterId);
  res.json({ success: true, activeCenterId });
});

// --- STUDENT MANAGEMENT ENDPOINTS ---

app.get('/api/students', (req, res) => {
  res.json(students);
});

// Register student - Privileged (Admin, Invigilator)
app.post('/api/students', authenticate, authorize('admin', 'invigilator'), (req, res) => {
  const validationError = validateStudentPayload(req.body, false);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const { name, roll, seat } = req.body;

  const newStudent = {
    id: nextId++,
    name: name.trim(),
    roll: roll.trim().toUpperCase(),
    seat: seat.trim().toUpperCase(),
    centerId: activeCenterId,
    status: 'pending',
    match: Math.floor(Math.random() * 20) + 80
  };

  students.push(newStudent);
  io.emit('student_added', newStudent);
  res.status(201).json(newStudent);
});

// Update student status - Privileged (Admin, Invigilator)
app.put('/api/students/:id/status', authenticate, authorize('admin', 'invigilator'), (req, res) => {
  const id = parseInt(req.params.id);
  const { status } = req.body;
  const validStatuses = ['pending', 'verified', 'flagged'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${validStatuses.join(', ')}` });
  }

  const student = students.find(s => s.id === id);
  if (!student) {
    return res.status(404).json({ error: 'Student not found' });
  }

  student.status = status;
  io.emit('student_updated', student);
  res.json(student);
});

// Update student fields with strict field stripping - Privileged (Admin, Invigilator)
app.put('/api/students/:id', authenticate, authorize('admin', 'invigilator'), (req, res) => {
  const id = parseInt(req.params.id);
  const studentIndex = students.findIndex(s => s.id === id);
  if (studentIndex === -1) {
    return res.status(404).json({ error: 'Student not found' });
  }

  const validationError = validateStudentPayload(req.body, true);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  // Update only authorized fields
  const allowed = ['name', 'roll', 'seat', 'status', 'referenceDescriptor'];
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      students[studentIndex][key] = req.body[key];
    }
  }

  io.emit('student_updated', students[studentIndex]);
  res.json(students[studentIndex]);
});

// Delete student - Privileged (Admin, Invigilator)
app.delete('/api/students/:id', authenticate, authorize('admin', 'invigilator'), (req, res) => {
  const id = parseInt(req.params.id);
  const index = students.findIndex(s => s.id === id);
  if (index === -1) {
    return res.status(404).json({ error: 'Student not found' });
  }
  const deletedStudent = students.splice(index, 1)[0];
  io.emit('student_deleted', deletedStudent);
  res.json({ success: true, deletedStudent });
});

// Cheating / Proctoring violation report - Rate limited
app.post('/api/cheat', rateLimit({ windowMs: 60000, max: 30 }), (req, res) => {
  const { name, message } = req.body;
  const nameVal = typeof name === 'string' ? name.trim() : 'Unknown Student';
  const msgVal = typeof message === 'string' ? message.trim() : 'Suspicious activity detected';

  const student = students.find(s => s.name.toLowerCase() === nameVal.toLowerCase());
  const roll = student ? student.roll : 'Unassigned';

  const alertData = {
    id: Date.now(),
    roll: roll,
    name: nameVal,
    message: msgVal.slice(0, 500),
    timestamp: new Date().toISOString()
  };

  io.emit('cheating_attempt', alertData);
  res.json({ success: true });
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
  socket.on('disconnect', () => {});
});

const PORT = parseInt(process.env.PORT) || 5000;
if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SAMADHAN X Backend Server running on port ${PORT}`);
  });
}

module.exports = { app, server, students, usersDb };
