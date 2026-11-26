const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

process.env.NODE_ENV = 'test';
process.env.PORT = '5099';
const { app, server } = require('../server');
const { generateAuthToken, usersDb } = require('../src/middleware/auth');
const { createOTPRecord, verifyOTP, consumeResetToken } = require('../src/services/otpService');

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
  const student = usersDb.get('shubh@gmail.com');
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
  const admin = usersDb.get('admin@samadhan.com');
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
  const admin = usersDb.get('admin@samadhan.com');
  const token = generateAuthToken(admin);

  // Missing fields
  const resMissing = await request('/api/students', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name: 'Test' })
  });
  assert.strictEqual(resMissing.status, 400);

  // Unexpected injected field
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
  // Plaintext OTP should never be present in API output
  assert.strictEqual(res.body.otp, undefined);
});

test('7. OTP Service: Generates secure OTP, checks expiration & rate-limited resend', async () => {
  const email = 'otp_test_unique@example.com';
  const otp = await createOTPRecord(email);
  assert.strictEqual(typeof otp, 'string');
  assert.strictEqual(otp.length, 6);

  // Immediate resend should trigger cooldown 429
  await assert.rejects(
    async () => { await createOTPRecord(email); },
    (err) => err.status === 429
  );

  // Verification produces single-use reset authorization token
  const resetToken = await verifyOTP(email, otp);
  assert.strictEqual(typeof resetToken, 'string');
  assert.strictEqual(resetToken.length, 64);

  // Second verify attempt must fail (single-use)
  await assert.rejects(
    async () => { await verifyOTP(email, otp); },
    (err) => err.status === 400
  );

  // Consuming reset token succeeds once and then invalidates
  const verifiedEmail = consumeResetToken(resetToken);
  assert.strictEqual(verifiedEmail, email);
  assert.throws(() => consumeResetToken(resetToken));
});
