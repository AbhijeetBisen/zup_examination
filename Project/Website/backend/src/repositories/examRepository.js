const { query } = require('../db/pool');

const DEFAULT_EXAM_STATE = {
  isStarted: false,
  startTime: null,
  durationMs: 3 * 60 * 60 * 1000,
  paperText: null
};

async function getExamState() {
  const res = await query(
    `SELECT value FROM platform_state WHERE key = 'exam_state'`
  );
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
  const res = await query(
    `SELECT value FROM platform_state WHERE key = 'active_center_id'`
  );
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

async function listExaminations() {
  const res = await query(
    `SELECT id, title, description, start_time AS "startTime", end_time AS "endTime",
            duration_minutes AS "durationMinutes", status, created_at AS "createdAt"
     FROM examinations
     ORDER BY id ASC`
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
  getExamState,
  broadcastExam,
  getActiveCenterId,
  setActiveCenterId,
  listCenters,
  listExaminations,
  getPublicQuestionsByExamId
};
