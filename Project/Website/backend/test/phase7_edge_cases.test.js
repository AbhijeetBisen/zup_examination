const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.PORT = '5107';

const userRepository = require('../src/repositories/userRepository');
const attemptRepository = require('../src/repositories/attemptRepository');
const questionRepository = require('../src/repositories/questionRepository');
const auditRepository = require('../src/repositories/auditRepository');
const { generateAuthToken, JWT_SECRET } = require('../src/middleware/auth');

const users = new Map([
  ['s1@samadhan.com', { id: 21, email: 's1@samadhan.com', name: 'Student One', role: 'student', status: 'active' }],
  ['s2@samadhan.com', { id: 22, email: 's2@samadhan.com', name: 'Student Two', role: 'student', status: 'active' }]
]);

const attempts = [
  {
    id: 101,
    examinationId: 1,
    studentId: 21,
    status: 'in_progress',
    startedAt: new Date(Date.now() - 3600000).toISOString(),
    expiresAt: new Date(Date.now() - 1000).toISOString(), // Expired 1s ago
    remainingSeconds: 0,
    score: 0,
    maxScore: 4
  }
];

userRepository.findByEmail = async (email) => users.get(email.toLowerCase().trim()) || null;
attemptRepository.findById = async (id) => attempts.find((a) => a.id === id) || null;
attemptRepository.submitAttempt = async (id) => {
  const a = attempts.find((x) => x.id === id);
  if (!a) return null;
  a.status = 'submitted';
  a.submittedAt = new Date().toISOString();
  return a;
};
attemptRepository.getAnswersForAttempt = async () => [];
questionRepository.listPublicByExam = async () => [];
auditRepository.logAction = async () => {};

const { server } = require('../server');
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server.listen(5107, '127.0.0.1', () => {
      baseUrl = 'http://127.0.0.1:5107';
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

test('Phase 7.1: Expired JWT is rejected with 401', async () => {
  const expiredToken = jwt.sign(
    { sub: 21, email: 's1@samadhan.com', role: 'student' },
    JWT_SECRET,
    { expiresIn: -10 }
  );
  const res = await api('/api/auth/me', {
    headers: { Authorization: `Bearer ${expiredToken}` }
  });
  assert.strictEqual(res.status, 401);
});

test('Phase 7.2: Student cannot access or modify another student attempt (403)', async () => {
  const s2Token = generateAuthToken(users.get('s2@samadhan.com'));
  const res = await api('/api/student/attempts/101', {
    headers: { Authorization: `Bearer ${s2Token}` }
  });
  assert.strictEqual(res.status, 403);
});

test('Phase 7.3: Expired attempt rejects answer updates (409) and auto-submits', async () => {
  const s1Token = generateAuthToken(users.get('s1@samadhan.com'));
  const res = await api('/api/student/attempts/101/answers', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${s1Token}` },
    body: JSON.stringify({ questionId: 1, answer: 'A' })
  });
  assert.strictEqual(res.status, 409);
  assert.match(res.body.error, /expired/i);
  assert.strictEqual(attempts[0].status, 'submitted');
});
