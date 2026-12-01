const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');
const userRepository = require('../repositories/userRepository');
const examRepository = require('../repositories/examRepository');
const attemptRepository = require('../repositories/attemptRepository');
const incidentRepository = require('../repositories/incidentRepository');

/**
 * Configures authenticated Socket.IO middleware, room authorization,
 * reconnection tracking, duplicate-event protection, and real-time events.
 */
function setupSocketServer(io) {
  // Track active connections per (examId:userId) -> Set<socketId> to avoid duplicate connect/disconnect events
  const activeExamConnections = new Map();
  // Track recent incident eventIds for duplicate-event protection (TTL 60s)
  const recentEventIds = new Map();

  function recordEventId(eventId) {
    if (!eventId || typeof eventId !== 'string') return false;
    const now = Date.now();
    // Prune expired entries occasionally
    if (recentEventIds.size > 500) {
      for (const [k, exp] of recentEventIds.entries()) {
        if (exp < now) recentEventIds.delete(k);
      }
    }
    if (recentEventIds.has(eventId) && recentEventIds.get(eventId) > now) {
      return true; // Duplicate
    }
    recentEventIds.set(eventId, now + 60000);
    return false;
  }

  // 1. Authenticate every Socket.IO handshake using verified JWT
  io.use(async (socket, next) => {
    try {
      const authToken = socket.handshake.auth?.token;
      const headerAuth = socket.handshake.headers?.authorization;
      const rawToken = authToken || (headerAuth && headerAuth.startsWith('Bearer ') ? headerAuth.slice(7) : null);

      if (!rawToken) {
        return next(new Error('Unauthorized: Missing authentication token'));
      }

      const decoded = jwt.verify(rawToken, JWT_SECRET);
      const user = await userRepository.findByEmail(decoded.email);
      if (!user || user.status !== 'active') {
        return next(new Error('Unauthorized: User not found or inactive'));
      }

      socket.user = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role
      };
      socket.joinedExams = new Set();
      return next();
    } catch (err) {
      return next(new Error('Unauthorized: Invalid or expired token'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.user;

    // Staff join global monitoring room
    if (user.role === 'admin' || user.role === 'invigilator') {
      socket.join('staff:global');
    }

    // Join examination session room with backend authorization
    socket.on('join_exam_session', async (payload = {}, ack) => {
      try {
        const examId = parseInt(payload.examId, 10);
        if (Number.isNaN(examId)) {
          if (ack) ack({ ok: false, error: 'Valid examId is required' });
          return;
        }

        const isStaff = user.role === 'admin' || user.role === 'invigilator';
        if (!isStaff) {
          const enrolled = await examRepository.isStudentEnrolled(examId, user.id);
          if (!enrolled) {
            if (ack) ack({ ok: false, error: 'Forbidden: Not enrolled in this examination' });
            return;
          }
        }

        const examRoom = `exam:${examId}`;
        socket.join(examRoom);
        socket.joinedExams.add(examId);

        if (isStaff) {
          socket.join(`exam:${examId}:staff`);
        } else {
          const key = `${examId}:${user.id}`;
          let sockets = activeExamConnections.get(key);
          const wasOffline = !sockets || sockets.size === 0;
          if (!sockets) {
            sockets = new Set();
            activeExamConnections.set(key, sockets);
          }
          sockets.add(socket.id);

          if (wasOffline) {
            io.to(`exam:${examId}:staff`).to('staff:global').emit('student_connected', {
              examId,
              studentId: user.id,
              name: user.name,
              email: user.email,
              timestamp: new Date().toISOString()
            });
          }
        }

        if (ack) ack({ ok: true, examId, room: examRoom });
      } catch (err) {
        if (ack) ack({ ok: false, error: 'Failed to join examination session' });
      }
    });

    // Leave examination session room
    socket.on('leave_exam_session', (payload = {}, ack) => {
      const examId = parseInt(payload.examId, 10);
      if (Number.isNaN(examId)) {
        if (ack) ack({ ok: false, error: 'Valid examId is required' });
        return;
      }

      socket.leave(`exam:${examId}`);
      socket.leave(`exam:${examId}:staff`);
      socket.joinedExams.delete(examId);

      if (user.role === 'student') {
        const key = `${examId}:${user.id}`;
        const sockets = activeExamConnections.get(key);
        if (sockets) {
          sockets.delete(socket.id);
          if (sockets.size === 0) {
            activeExamConnections.delete(key);
            io.to(`exam:${examId}:staff`).to('staff:global').emit('student_disconnected', {
              examId,
              studentId: user.id,
              name: user.name,
              timestamp: new Date().toISOString()
            });
          }
        }
      }

      if (ack) ack({ ok: true, examId });
    });

    // Persist proctoring incident BEFORE broadcasting to authorized staff rooms
    socket.on('submit_proctoring_incident', async (payload = {}, ack) => {
      try {
        const { examId, attemptId, incidentType, severity, description, eventId, evidenceMetadata } = payload;
        if (!description || typeof description !== 'string') {
          if (ack) ack({ ok: false, error: 'description is required' });
          return;
        }

        if (eventId && recordEventId(`${user.id}:${eventId}`)) {
          if (ack) ack({ ok: true, duplicate: true });
          return;
        }

        const validSeverities = ['low', 'medium', 'high', 'critical'];
        const sev = validSeverities.includes(severity) ? severity : 'medium';
        const safeMetadata = (evidenceMetadata && typeof evidenceMetadata === 'object' && !Array.isArray(evidenceMetadata))
          ? evidenceMetadata
          : {};

        const incident = await incidentRepository.createIncident({
          attemptId: attemptId ? parseInt(attemptId, 10) : null,
          studentName: user.name,
          rollNumber: user.email,
          incidentType: typeof incidentType === 'string' ? incidentType.slice(0, 64) : 'proctoring_alert',
          severity: sev,
          description: description.trim().slice(0, 500),
          evidenceMetadata: safeMetadata
        });

        const parsedExamId = parseInt(examId, 10);
        if (!Number.isNaN(parsedExamId)) {
          io.to(`exam:${parsedExamId}:staff`).emit('proctoring_incident_created', incident);
        }
        io.to('staff:global').emit('proctoring_incident_created', incident);
        io.to('staff:global').emit('cheating_attempt', incident);

        if (ack) ack({ ok: true, incident });
      } catch (err) {
        if (ack) ack({ ok: false, error: 'Failed to record incident' });
      }
    });

    // Real-time idempotent answer update
    socket.on('update_answer', async (payload = {}, ack) => {
      try {
        const attemptId = parseInt(payload.attemptId, 10);
        const questionId = parseInt(payload.questionId, 10);
        if (Number.isNaN(attemptId) || Number.isNaN(questionId) || payload.answer === undefined) {
          if (ack) ack({ ok: false, error: 'attemptId, questionId, and answer are required' });
          return;
        }

        const attempt = await attemptRepository.findById(attemptId);
        if (!attempt || attempt.studentId !== user.id) {
          if (ack) ack({ ok: false, error: 'Forbidden' });
          return;
        }
        if (attempt.status !== 'in_progress' || attempt.remainingSeconds <= 0) {
          if (ack) ack({ ok: false, error: 'Attempt is closed or expired' });
          return;
        }

        const saved = await attemptRepository.saveAnswer({
          attemptId,
          questionId,
          answerData: { selected: payload.answer }
        });

        io.to(`exam:${attempt.examinationId}:staff`).emit('student_status_updated', {
          examId: attempt.examinationId,
          studentId: user.id,
          attemptId,
          status: 'answering',
          timestamp: new Date().toISOString()
        });

        if (ack) ack({ ok: true, answer: saved });
      } catch (err) {
        if (ack) ack({ ok: false, error: 'Failed to save answer' });
      }
    });

    socket.on('disconnect', () => {
      if (user.role === 'student' && socket.joinedExams) {
        for (const examId of socket.joinedExams) {
          const key = `${examId}:${user.id}`;
          const sockets = activeExamConnections.get(key);
          if (sockets) {
            sockets.delete(socket.id);
            if (sockets.size === 0) {
              activeExamConnections.delete(key);
              io.to(`exam:${examId}:staff`).to('staff:global').emit('student_disconnected', {
                examId,
                studentId: user.id,
                name: user.name,
                timestamp: new Date().toISOString()
              });
            }
          }
        }
      }
    });
  });
}

module.exports = { setupSocketServer };
