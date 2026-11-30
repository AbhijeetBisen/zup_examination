const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

const poolModule = require('../src/db/pool');
const examRepository = require('../src/repositories/examRepository');
const studentRepository = require('../src/repositories/studentRepository');
const incidentRepository = require('../src/repositories/incidentRepository');

test('Phase 2.1: Initial SQL migration defines all required entities and constraints', () => {
  const sqlPath = path.join(__dirname, '../src/db/migrations/001_initial_schema.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  const requiredTables = [
    'users',
    'examinations',
    'questions',
    'examination_sessions',
    'student_attempts',
    'answers',
    'examination_centers',
    'seats',
    'proctoring_incidents',
    'audit_logs',
    'center_students',
    'platform_state'
  ];

  for (const table of requiredTables) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `Missing table ${table}`);
  }
});

test('Phase 2.2: Public question query omits correct_answer column', async () => {
  let capturedSql = '';
  const origQuery = poolModule.pool.query.bind(poolModule.pool);
  poolModule.pool.query = async (sql, params) => {
    capturedSql = sql;
    return {
      rows: [
        {
          id: 1,
          examinationId: params[0],
          questionText: 'Sample Q?',
          questionType: 'mcq',
          marks: 4,
          options: ['A', 'B'],
          orderIndex: 1
        }
      ]
    };
  };

  try {
    const questions = await examRepository.getPublicQuestionsByExamId(1);
    assert.strictEqual(questions.length, 1);
    assert.strictEqual(questions[0].correct_answer, undefined);
    assert.strictEqual(questions[0].correctAnswer, undefined);
    assert.ok(!capturedSql.includes('correct_answer'), 'Public query must not select correct_answer');
  } finally {
    poolModule.pool.query = origQuery;
  }
});

test('Phase 2.3: Student repository maps and persists fields cleanly', async () => {
  const origQuery = poolModule.pool.query.bind(poolModule.pool);
  poolModule.pool.query = async (sql) => {
    if (sql.includes('INSERT INTO center_students')) {
      return {
        rows: [{
          id: 42,
          center_id: 1,
          name: 'Alice',
          roll: 'CS-2026-042',
          seat: 'A-10',
          status: 'pending',
          match_score: 92,
          reference_descriptor: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        }]
      };
    }
    return { rows: [] };
  };

  try {
    const created = await studentRepository.createStudent({
      name: 'Alice',
      roll: 'cs-2026-042',
      seat: 'a-10',
      centerId: 1,
      matchScore: 92
    });
    assert.strictEqual(created.id, 42);
    assert.strictEqual(created.roll, 'CS-2026-042');
    assert.strictEqual(created.seat, 'A-10');
    assert.strictEqual(created.status, 'pending');
  } finally {
    poolModule.pool.query = origQuery;
  }
});

test('Phase 2.4: Incident repository persists incident records', async () => {
  const origQuery = poolModule.pool.query.bind(poolModule.pool);
  poolModule.pool.query = async () => ({
    rows: [{
      id: 7,
      attemptId: null,
      centerStudentId: 42,
      name: 'Alice',
      roll: 'CS-2026-042',
      incidentType: 'blur_event',
      severity: 'high',
      message: 'Window lost focus',
      timestamp: new Date().toISOString(),
      reviewStatus: 'pending'
    }]
  });

  try {
    const incident = await incidentRepository.createIncident({
      centerStudentId: 42,
      studentName: 'Alice',
      rollNumber: 'CS-2026-042',
      incidentType: 'blur_event',
      severity: 'high',
      description: 'Window lost focus'
    });
    assert.strictEqual(incident.id, 7);
    assert.strictEqual(incident.reviewStatus, 'pending');
    assert.strictEqual(incident.severity, 'high');
  } finally {
    poolModule.pool.query = origQuery;
  }
});
