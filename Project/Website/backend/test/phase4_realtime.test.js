const test = require('node:test');
const assert = require('node:assert');
const { io: Client } = require('socket.io-client');

process.env.NODE_ENV = 'test';
process.env.PORT = '5104';

const userRepository = require('../src/repositories/userRepository');
const examRepository = require('../src/repositories/examRepository');
const incidentRepository = require('../src/repositories/incidentRepository');
const { generateAuthToken } = require('../src/middleware/auth');

const users = new Map([
  ['invig@samadhan.com', { id: 10, email: 'invig@samadhan.com', name: 'Invig', role: 'invigilator', status: 'active' }],
  ['student1@samadhan.com', { id: 11, email: 'student1@samadhan.com', name: 'Student1', role: 'student', status: 'active' }],
  ['student2@samadhan.com', { id: 12, email: 'student2@samadhan.com', name: 'Student2', role: 'student', status: 'active' }]
]);

const persistedIncidents = [];

userRepository.findByEmail = async (email) => users.get(email.toLowerCase().trim()) || null;
examRepository.isStudentEnrolled = async (examId, studentId) => examId === 1 && studentId === 11;
incidentRepository.createIncident = async (data) => {
  const rec = { id: persistedIncidents.length + 1, ...data, timestamp: new Date().toISOString() };
  persistedIncidents.push(rec);
  return rec;
};

const { server } = require('../server');
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server.listen(5104, '127.0.0.1', () => {
      baseUrl = 'http://127.0.0.1:5104';
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('Phase 4.1: Unauthenticated Socket.IO connection is rejected', async () => {
  await new Promise((resolve, reject) => {
    const client = Client(baseUrl, { reconnection: false });
    client.on('connect', () => {
      client.close();
      reject(new Error('Should not have connected without token'));
    });
    client.on('connect_error', (err) => {
      assert.match(err.message, /Unauthorized/i);
      client.close();
      resolve();
    });
  });
});

test('Phase 4.2: Room authorization, incident persistence before broadcast, privacy, and duplicate protection', async () => {
  const invigToken = generateAuthToken(users.get('invig@samadhan.com'));
  const student1Token = generateAuthToken(users.get('student1@samadhan.com'));
  const student2Token = generateAuthToken(users.get('student2@samadhan.com'));

  const invigClient = Client(baseUrl, { auth: { token: invigToken }, reconnection: false });
  const student1Client = Client(baseUrl, { auth: { token: student1Token }, reconnection: false });
  const student2Client = Client(baseUrl, { auth: { token: student2Token }, reconnection: false });

  await Promise.all([
    new Promise((res) => invigClient.on('connect', res)),
    new Promise((res) => student1Client.on('connect', res)),
    new Promise((res) => student2Client.on('connect', res))
  ]);

  try {
    // Invigilator and enrolled student join exam 1
    const invigJoin = await new Promise((res) => invigClient.emit('join_exam_session', { examId: 1 }, res));
    assert.strictEqual(invigJoin.ok, true);

    const s1Join = await new Promise((res) => student1Client.emit('join_exam_session', { examId: 1 }, res));
    assert.strictEqual(s1Join.ok, true);

    // Unenrolled student2 cannot join exam 1
    const s2Join = await new Promise((res) => student2Client.emit('join_exam_session', { examId: 1 }, res));
    assert.strictEqual(s2Join.ok, false);
    assert.match(s2Join.error, /Forbidden/i);

    // Student1 submits proctoring incident; invigilator receives it, student2 does NOT
    let student2ReceivedIncident = false;
    student2Client.on('proctoring_incident_created', () => {
      student2ReceivedIncident = true;
    });

    const receivedByInvig = new Promise((res) => {
      invigClient.once('proctoring_incident_created', (inc) => res(inc));
    });

    const ack1 = await new Promise((res) => {
      student1Client.emit('submit_proctoring_incident', {
        examId: 1,
        incidentType: 'blur_event',
        severity: 'high',
        description: 'Window lost focus',
        eventId: 'evt-unique-1'
      }, res);
    });

    assert.strictEqual(ack1.ok, true);
    assert.strictEqual(persistedIncidents.length, 1);

    const broadcastInc = await receivedByInvig;
    assert.strictEqual(broadcastInc.id, persistedIncidents[0].id);
    assert.strictEqual(student2ReceivedIncident, false);

    // Duplicate eventId is ignored without persisting a second incident
    const ackDup = await new Promise((res) => {
      student1Client.emit('submit_proctoring_incident', {
        examId: 1,
        incidentType: 'blur_event',
        severity: 'high',
        description: 'Window lost focus',
        eventId: 'evt-unique-1'
      }, res);
    });
    assert.strictEqual(ackDup.ok, true);
    assert.strictEqual(ackDup.duplicate, true);
    assert.strictEqual(persistedIncidents.length, 1);
  } finally {
    invigClient.close();
    student1Client.close();
    student2Client.close();
  }
});
