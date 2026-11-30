const { query } = require('../db/pool');

const DEFAULT_EXAM_STATE = {
  isStarted: false,
  startTime: null,
  durationMs: 3 * 60 * 60 * 1000,
  paperText: null
};

const PERMITTED_TRANSITIONS = {
  draft: ['published', 'scheduled', 'archived'],
  published: ['scheduled', 'active', 'archived'],
  scheduled: ['active', 'completed', 'archived'],
  active: ['completed', 'archived'],
  completed: ['archived'],
  archived: []
};

function canTransitionStatus(fromStatus, toStatus) {
  const allowed = PERMITTED_TRANSITIONS[fromStatus] || [];
  return allowed.includes(toStatus);
}

async function getExamState() {
  const res = await query(`SELECT value FROM platform_state WHERE key = 'exam_state'`);
  return res.rows[0]?.value || { ...DEFAULT_EXAM_STATE };
}

async function broadcastExam(paperText) {
  const nextState = {
    isStarted: true,
    startTime: Date.now(),
    durationMs: 3 * 60 * 60 * 1000,
    paperText
  };

  await query(
    `INSERT INTO platform_state (key, value, updated_at)
     VALUES ('exam_state', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(nextState)]
  );

  return nextState;
}

async function getActiveCenterId() {
  const res = await query(`SELECT value FROM platform_state WHERE key = 'active_center_id'`);
  const val = res.rows[0]?.value;
  return typeof val === 'number' ? val : 1;
}

async function setActiveCenterId(centerId) {
  await query(
    `INSERT INTO platform_state (key, value, updated_at)
     VALUES ('active_center_id', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(centerId)]
  );
  return centerId;
}

async function listCenters() {
  const res = await query(
    `SELECT id, name, location, expected_count AS "expectedCount", status
     FROM examination_centers
     ORDER BY id ASC`
  );
  return res.rows;
}

async function createCenter({ name, location, expectedCount = 50 }) {
  const res = await query(
    `INSERT INTO examination_centers (name, location, expected_count, status)
     VALUES ($1, $2, $3, 'active')
     RETURNING id, name, location, expected_count AS "expectedCount", status`,
    [name.trim(), location.trim(), expectedCount]
  );
  return res.rows[0];
}

async function listExaminations() {
  const res = await query(
    `SELECT e.id, e.title, e.description, e.start_time AS "startTime", e.end_time AS "endTime",
            e.duration_minutes AS "durationMinutes", e.status, e.created_at AS "createdAt",
            (SELECT COUNT(*)::int FROM questions q WHERE q.examination_id = e.id) AS "questionCount",
            (SELECT COUNT(*)::int FROM examination_enrollments en WHERE en.examination_id = e.id AND en.status = 'enrolled') AS "enrolledCount"
     FROM examinations e
     ORDER BY e.id ASC`
  );
  return res.rows;
}

async function findExaminationById(id) {
  const res = await query(
    `SELECT id, title, description, start_time AS "startTime", end_time AS "endTime",
            duration_minutes AS "durationMinutes", status, created_by AS "createdBy",
            created_at AS "createdAt"
     FROM examinations
     WHERE id = $1`,
    [id]
  );
  return res.rows[0] || null;
}

async function createExamination({ title, description = '', startTime = null, endTime = null, durationMinutes = 180, createdBy = null }) {
  const res = await query(
    `INSERT INTO examinations (title, description, start_time, end_time, duration_minutes, status, created_by)
     VALUES ($1, $2, $3, $4, $5, 'draft', $6)
     RETURNING id, title, description, start_time AS "startTime", end_time AS "endTime",
               duration_minutes AS "durationMinutes", status, created_at AS "createdAt"`,
    [title.trim(), description.trim(), startTime, endTime, durationMinutes, createdBy]
  );
  return res.rows[0];
}

async function updateExamination(id, { title, description, startTime, endTime, durationMinutes }) {
  const updates = [];
  const values = [];
  let idx = 1;

  if (title !== undefined) { updates.push(`title = $${idx++}`); values.push(title.trim()); }
  if (description !== undefined) { updates.push(`description = $${idx++}`); values.push(description.trim()); }
  if (startTime !== undefined) { updates.push(`start_time = $${idx++}`); values.push(startTime); }
  if (endTime !== undefined) { updates.push(`end_time = $${idx++}`); values.push(endTime); }
  if (durationMinutes !== undefined) { updates.push(`duration_minutes = $${idx++}`); values.push(durationMinutes); }

  if (updates.length === 0) return findExaminationById(id);

  values.push(id);
  const res = await query(
    `UPDATE examinations SET ${updates.join(', ')} WHERE id = $${idx}
     RETURNING id, title, description, start_time AS "startTime", end_time AS "endTime",
               duration_minutes AS "durationMinutes", status, created_at AS "createdAt"`,
    values
  );
  return res.rows[0] || null;
}

async function updateExaminationStatus(id, status) {
  const res = await query(
    `UPDATE examinations SET status = $2 WHERE id = $1
     RETURNING id, title, description, start_time AS "startTime", end_time AS "endTime",
               duration_minutes AS "durationMinutes", status, created_at AS "createdAt"`,
    [id, status]
  );
  return res.rows[0] || null;
}

async function enrollStudent({ examinationId, studentId, centerId = null, seatId = null }) {
  const res = await query(
    `INSERT INTO examination_enrollments (examination_id, student_id, center_id, seat_id, status)
     VALUES ($1, $2, $3, $4, 'enrolled')
     ON CONFLICT (examination_id, student_id)
     DO UPDATE SET center_id = EXCLUDED.center_id, seat_id = EXCLUDED.seat_id, status = 'enrolled'
     RETURNING id, examination_id AS "examinationId", student_id AS "studentId",
               center_id AS "centerId", seat_id AS "seatId", status, created_at AS "createdAt"`,
    [examinationId, studentId, centerId, seatId]
  );
  return res.rows[0];
}

async function listEnrollments(examinationId) {
  const res = await query(
    `SELECT en.id, en.examination_id AS "examinationId", en.student_id AS "studentId",
            u.name AS "studentName", u.email AS "studentEmail",
            en.center_id AS "centerId", c.name AS "centerName", en.status
     FROM examination_enrollments en
     JOIN users u ON u.id = en.student_id
     LEFT JOIN examination_centers c ON c.id = en.center_id
     WHERE en.examination_id = $1
     ORDER BY en.id ASC`,
    [examinationId]
  );
  return res.rows;
}

async function isStudentEnrolled(examinationId, studentId) {
  const res = await query(
    `SELECT id FROM examination_enrollments
     WHERE examination_id = $1 AND student_id = $2 AND status = 'enrolled'`,
    [examinationId, studentId]
  );
  return res.rows.length > 0;
}

async function listEligibleExaminationsForStudent(studentId) {
  const res = await query(
    `SELECT e.id, e.title, e.description, e.start_time AS "startTime", e.end_time AS "endTime",
            e.duration_minutes AS "durationMinutes", e.status,
            c.name AS "centerName", c.location AS "centerLocation",
            a.id AS "latestAttemptId", a.status AS "attemptStatus", a.score, a.max_score AS "maxScore",
            a.submitted_at AS "submittedAt"
     FROM examinations e
     JOIN examination_enrollments en ON en.examination_id = e.id AND en.student_id = $1 AND en.status = 'enrolled'
     LEFT JOIN examination_centers c ON c.id = en.center_id
     LEFT JOIN LATERAL (
       SELECT id, status, score, max_score, submitted_at
       FROM student_attempts
       WHERE examination_id = e.id AND student_id = $1
       ORDER BY started_at DESC
       LIMIT 1
     ) a ON true
     WHERE e.status IN ('published', 'scheduled', 'active', 'completed')
     ORDER BY e.id ASC`,
    [studentId]
  );
  return res.rows;
}

/**
 * Returns questions for an examination without exposing correct_answer.
 */
async function getPublicQuestionsByExamId(examinationId) {
  const res = await query(
    `SELECT id, examination_id AS "examinationId", question_text AS "questionText",
            question_type AS "questionType", marks, options, order_index AS "orderIndex"
     FROM questions
     WHERE examination_id = $1
     ORDER BY order_index ASC, id ASC`,
    [examinationId]
  );
  return res.rows;
}

module.exports = {
  PERMITTED_TRANSITIONS,
  canTransitionStatus,
  getExamState,
  broadcastExam,
  getActiveCenterId,
  setActiveCenterId,
  listCenters,
  createCenter,
  listExaminations,
  findExaminationById,
  createExamination,
  updateExamination,
  updateExaminationStatus,
  enrollStudent,
  listEnrollments,
  isStudentEnrolled,
  listEligibleExaminationsForStudent,
  getPublicQuestionsByExamId
};
