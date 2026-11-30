const test = require('node:test');
const assert = require('node:assert');

process.env.NODE_ENV = 'test';
process.env.PORT = '5103';

const userRepository = require('../src/repositories/userRepository');
const examRepository = require('../src/repositories/examRepository');
const questionRepository = require('../src/repositories/questionRepository');
const attemptRepository = require('../src/repositories/attemptRepository');
const incidentRepository = require('../src/repositories/incidentRepository');
const auditRepository = require('../src/repositories/auditRepository');
const { generateAuthToken } = require('../src/middleware/auth');

const users = new Map([
  ['admin@samadhan.com', { id: 1, email: 'admin@samadhan.com', name: 'Admin', role: 'admin', status: 'active' }],
  ['harsh@gmail.com', { id: 2, email: 'harsh@gmail.com', name: 'Harsh', role: 'invigilator', status: 'active' }],
  ['shubh@gmail.com', { id: 3, email: 'shubh@gmail.com', name: 'Shubh', role: 'student', status: 'active' }]
]);

const exams = [];
const questions = [];
const enrollments = [];
const attempts = [];
const answers = [];
const incidents = [{ id: 1, name: 'Shubh', roll: 'CS-001', message: 'Tab switch', reviewStatus: 'pending' }];

userRepository.findByEmail = async (email) => users.get(email.toLowerCase().trim()) || null;
userRepository.findOrCreateUser = async (email, name) => {
  const k = email.toLowerCase().trim();
  if (!users.has(k)) users.set(k, { id: users.size + 1, email: k, name: name || k, role: 'student', status: 'active' });
  return users.get(k);
};

examRepository.createExamination = async (data) => {
  const e = { id: exams.length + 1, ...data, status: 'draft', createdAt: new Date().toISOString() };
  exams.push(e);
  return e;
};
examRepository.findExaminationById = async (id) => exams.find((e) => e.id === id) || null;
examRepository.updateExaminationStatus = async (id, status) => {
  const e = exams.find((x) => x.id === id);
  if (!e) return null;
  e.status = status;
  return e;
};
examRepository.enrollStudent = async ({ examinationId, studentId, centerId }) => {
  const en = { id: enrollments.length + 1, examinationId, studentId, centerId, status: 'enrolled' };
  enrollments.push(en);
  return en;
};
examRepository.isStudentEnrolled = async (examId, studentId) =>
  enrollments.some((en) => en.examinationId === examId && en.studentId === studentId && en.status === 'enrolled');

questionRepository.createQuestion = async (data) => {
  const q = { id: questions.length + 1, ...data };
  questions.push(q);
  return q;
};
questionRepository.listPublicByExam = async (examId) =>
  questions.filter((q) => q.examinationId === examId).map(({ correctAnswer, ...pub }) => pub);

attemptRepository.findLatestAttempt = async (examId, studentId) =>
  attempts.filter((a) => a.examinationId === examId && a.studentId === studentId).slice(-1)[0] || null;
attemptRepository.findById = async (id) => attempts.find((a) => a.id === id) || null;
attemptRepository.createAttempt = async ({ examinationId, studentId, durationMinutes }) => {
  const sec = (durationMinutes || 60) * 60;
  const a = {
    id: attempts.length + 1,
    examinationId,
    studentId,
    status: 'in_progress',
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + sec * 1000).toISOString(),
    remainingSeconds: sec,
    score: 0,
    maxScore: 0
  };
  attempts.push(a);
  return a;
};
attemptRepository.saveAnswer = async ({ attemptId, questionId, answerData }) => {
  const idx = answers.findIndex((a) => a.attemptId === attemptId && a.questionId === questionId);
  const rec = { id: idx === -1 ? answers.length + 1 : answers[idx].id, attemptId, questionId, answerData, savedAt: new Date().toISOString() };
  if (idx === -1) answers.push(rec);
  else answers[idx] = rec;
  return rec;
};
attemptRepository.getAnswersForAttempt = async (attemptId) => answers.filter((a) => a.attemptId === attemptId);
attemptRepository.submitAttempt = async (attemptId) => {
  const a = attempts.find((x) => x.id === attemptId);
  if (!a) return null;
  if (a.status === 'submitted') return a;
  const qs = questions.filter((q) => q.examinationId === a.examinationId);
  let score = 0;
  let maxScore = 0;
  for (const q of qs) {
    maxScore += q.marks;
    const ans = answers.find((x) => x.attemptId === attemptId && x.questionId === q.id);
    if (ans?.answerData?.selected === q.correctAnswer) score += q.marks;
  }
  a.status = 'submitted';
  a.submittedAt = new Date().toISOString();
  a.score = score;
  a.maxScore = maxScore;
  return a;
};

incidentRepository.reviewIncident = async (id, { reviewStatus, reviewedBy, resolutionNotes }) => {
  const inc = incidents.find((i) => i.id === id);
  if (!inc) return null;
  inc.reviewStatus = reviewStatus;
  inc.reviewedBy = reviewedBy;
  inc.resolutionNotes = resolutionNotes;
  return inc;
};
auditRepository.logAction = async () => {};

const { server } = require('../server');
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server.listen(5103, '127.0.0.1', () => {
      baseUrl = 'http://127.0.0.1:5103';
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function api(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  return { status: res.status, body: await res.json() };
}

test('Phase 3: Full examination lifecycle (create -> publish -> attempt -> autosave -> submit -> review)', async () => {
  const adminToken = generateAuthToken(users.get('admin@samadhan.com'));
  const studentToken = generateAuthToken(users.get('shubh@gmail.com'));
  const invigToken = generateAuthToken(users.get('harsh@gmail.com'));

  // 1. Admin creates draft exam
  const createRes = await api('/api/examinations', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ title: 'Operating Systems', durationMinutes: 90 })
  });
  assert.strictEqual(createRes.status, 201);
  const examId = createRes.body.id;

  // 2. Invalid state transition (draft -> completed) rejected
  const badTrans = await api(`/api/examinations/${examId}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: 'completed' })
  });
  assert.strictEqual(badTrans.status, 400);

  // 3. Student cannot start draft exam
  const earlyAttempt = await api(`/api/student/examinations/${examId}/attempts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${studentToken}` }
  });
  assert.strictEqual(earlyAttempt.status, 403);

  // 4. Admin adds question, enrolls student, publishes & activates exam
  const qRes = await api(`/api/examinations/${examId}/questions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      questionText: 'Which scheduling algorithm can cause starvation?',
      options: ['FIFO', 'Round Robin', 'SJF'],
      correctAnswer: 'SJF',
      marks: 4
    })
  });
  assert.strictEqual(qRes.status, 201);
  const questionId = qRes.body.id;

  await api(`/api/examinations/${examId}/enrollments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ studentEmail: 'shubh@gmail.com' })
  });

  const pubRes = await api(`/api/examinations/${examId}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: 'published' })
  });
  assert.strictEqual(pubRes.status, 200);

  // 5. Student starts attempt; correctAnswer must not be exposed
  const startRes = await api(`/api/student/examinations/${examId}/attempts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${studentToken}` }
  });
  assert.strictEqual(startRes.status, 201);
  assert.strictEqual(startRes.body.questions[0].correctAnswer, undefined);
  const attemptId = startRes.body.attempt.id;

  // 6. Idempotent answer autosave
  const save1 = await api(`/api/student/attempts/${attemptId}/answers`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${studentToken}` },
    body: JSON.stringify({ questionId, answer: 'FIFO' })
  });
  assert.strictEqual(save1.status, 200);

  const save2 = await api(`/api/student/attempts/${attemptId}/answers`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${studentToken}` },
    body: JSON.stringify({ questionId, answer: 'SJF' })
  });
  assert.strictEqual(save2.status, 200);

  // 7. Submit and verify grading + idempotent repeat submit + post-submit lock
  const sub1 = await api(`/api/student/attempts/${attemptId}/submit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${studentToken}` }
  });
  assert.strictEqual(sub1.status, 200);
  assert.strictEqual(sub1.body.attempt.status, 'submitted');
  assert.strictEqual(sub1.body.attempt.score, 4);
  assert.strictEqual(sub1.body.attempt.maxScore, 4);

  const sub2 = await api(`/api/student/attempts/${attemptId}/submit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${studentToken}` }
  });
  assert.strictEqual(sub2.status, 200);

  const editAfterSubmit = await api(`/api/student/attempts/${attemptId}/answers`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${studentToken}` },
    body: JSON.stringify({ questionId, answer: 'FIFO' })
  });
  assert.strictEqual(editAfterSubmit.status, 409);

  // 8. Invigilator reviews incident
  const revRes = await api('/api/incidents/1/review', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${invigToken}` },
    body: JSON.stringify({ reviewStatus: 'confirmed', resolutionNotes: 'Verified tab switch' })
  });
  assert.strictEqual(revRes.status, 200);
  assert.strictEqual(revRes.body.reviewStatus, 'confirmed');
});
