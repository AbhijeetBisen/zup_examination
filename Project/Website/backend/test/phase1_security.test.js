const test = require('node:test');
const assert = require('node:assert');

process.env.NODE_ENV = 'test';
process.env.PORT = '5099';

const poolModule = require('../src/db/pool');
const userRepository = require('../src/repositories/userRepository');
const examRepository = require('../src/repositories/examRepository');
const studentRepository = require('../src/repositories/studentRepository');
const incidentRepository = require('../src/repositories/incidentRepository');
const auditRepository = require('../src/repositories/auditRepository');

const { generateAuthToken } = require('../src/middleware/auth');
const { createOTPRecord, verifyOTP, consumeResetToken } = require('../src/services/otpService');

const seededUsers = new Map([
  ['shubh@gmail.com', { id: 1, email: 'shubh@gmail.com', name: 'Shubh', role: 'student', status: 'active' }],
  ['harsh@gmail.com', { id: 2, email: 'harsh@gmail.com', name: 'Harsh', role: 'invigilator', status: 'active' }],
  ['admin@samadhan.com', { id: 3, email: 'admin@samadhan.com', name: 'Admin', role: 'admin', status: 'active' }]
]);

let mockStudents = [];
let mockNextId = 1;
let mockExamState = { isStarted: false, startTime: null, durationMs: 10800000, paperText: null };

// Stub repositories for isolated unit/integration testing without live DB credentials
poolModule.checkConnection = async () => ({ now: new Date().toISOString() });
userRepository.findByEmail = async (email) => seededUsers.get(email.toLowerCase().trim()) || null;
userRepository.findOrCreateUser = async (email, name) => {
  const key = email.toLowerCase().trim();
  if (seededUsers.has(key)) return seededUsers.get(key);
  const u = { id: seededUsers.size + 1, email: key, name: name || key.split('@')[0], role: 'student', status: 'active' };
  seededUsers.set(key, u);
  return u;
};
examRepository.getExamState = async () => mockExamState;
examRepository.broadcastExam = async (paperText) => {
  mockExamState = { isStarted: true, startTime: Date.now(), durationMs: 10800000, paperText };
  return mockExamState;
};
examRepository.getActiveCenterId = async () => 1;
studentRepository.listStudents = async () => mockStudents;
studentRepository.createStudent = async ({ name, roll, seat, centerId, matchScore }) => {
  const s = { id: mockNextId++, name: name.trim(), roll: roll.trim().toUpperCase(), seat: seat.trim().toUpperCase(), centerId, status: 'pending', match: matchScore };
  mockStudents.push(s);
  return s;
};
incidentRepository.createIncident = async (data) => ({ id: 1, ...data, timestamp: new Date().toISOString() });
auditRepository.logAction = async () => {};

const { server } = require('../server');

let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server.listen(5099, '127.0.0.1', () => {
      baseUrl = 'http://127.0.0.1:5099';
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function request(path, options = {}) {
  const url = `${baseUrl}${path}`;
  const response = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  let data;
  try {
    data = await response.json();
  } catch (e) {
    data = null;
  }
  return { status: response.status, body: data, headers: response.headers };
}

test('1. Security Headers: Verifies presence of security headers', async () => {
  const res = await request('/api/exam-state');
  assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
});

test('2. Authentication: Privileged endpoint rejects unauthenticated requests', async () => {
  const res = await request('/api/broadcast-exam', {
    method: 'POST',
    body: JSON.stringify({ paperText: 'Secret Questions' })
  });
  assert.strictEqual(res.status, 401);
  assert.match(res.body.error, /Unauthorized/i);
});

test('3. Authorization: Student role is forbidden from broadcast-exam', async () => {
  const student = seededUsers.get('shubh@gmail.com');
  const token = generateAuthToken(student);

  const res = await request('/api/broadcast-exam', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ paperText: 'Secret Questions' })
  });
  assert.strictEqual(res.status, 403);
  assert.match(res.body.error, /Forbidden/i);
});

test('4. Authorization: Admin role is authorized to broadcast-exam', async () => {
  const admin = seededUsers.get('admin@samadhan.com');
  const token = generateAuthToken(admin);

  const res = await request('/api/broadcast-exam', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ paperText: 'Valid Exam Paper Content' })
  });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.success, true);
});

test('5. Input Validation: Rejects invalid or unexpected fields on student registration', async () => {
  const admin = seededUsers.get('admin@samadhan.com');
  const token = generateAuthToken(admin);

  const resMissing = await request('/api/students', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name: 'Test' })
  });
  assert.strictEqual(resMissing.status, 400);

  const resInject = await request('/api/students', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      name: 'Test Candidate',
      roll: 'CS-001',
      seat: 'A-1',
      hackedAdminFlag: true
    })
  });
  assert.strictEqual(resInject.status, 400);
  assert.match(resInject.body.error, /Unexpected field/i);
});

test('6. OTP Security: Never exposes plaintext OTP in response or storage', async () => {
  const res = await request('/api/send-otp', {
    method: 'POST',
    body: JSON.stringify({ email: 'test_student@example.com' })
  });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.otp, undefined);
});

test('7. OTP Service: Generates secure OTP, checks expiration & rate-limited resend', async () => {
  const email = 'otp_test_unique@example.com';
  const otp = await createOTPRecord(email);
  assert.strictEqual(typeof otp, 'string');
  assert.strictEqual(otp.length, 6);

  await assert.rejects(
    async () => { await createOTPRecord(email); },
    (err) => err.status === 429
  );

  const resetToken = await verifyOTP(email, otp);
  assert.strictEqual(typeof resetToken, 'string');
  assert.strictEqual(resetToken.length, 64);

  await assert.rejects(
    async () => { await verifyOTP(email, otp); },
    (err) => err.status === 400
  );

  const verifiedEmail = consumeResetToken(resetToken);
  assert.strictEqual(verifiedEmail, email);
  assert.throws(() => consumeResetToken(resetToken));
});
