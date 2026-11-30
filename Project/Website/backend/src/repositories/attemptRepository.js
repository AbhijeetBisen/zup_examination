const { query, getClient } = require('../db/pool');

function computeRemainingSeconds(attempt) {
  if (!attempt || attempt.status !== 'in_progress') return 0;
  if (!attempt.expiresAt) return attempt.remainingTime || 0;
  const diffMs = new Date(attempt.expiresAt).getTime() - Date.now();
  return Math.max(0, Math.floor(diffMs / 1000));
}

function mapAttempt(row) {
  if (!row) return null;
  const mapped = {
    id: row.id,
    examinationId: row.examination_id,
    studentId: row.student_id,
    sessionId: row.session_id,
    status: row.status,
    startedAt: row.started_at,
    submittedAt: row.submitted_at,
    expiresAt: row.expires_at,
    remainingTime: row.remaining_time,
    score: row.score ?? 0,
    maxScore: row.max_score ?? 0,
    studentName: row.student_name,
    studentEmail: row.student_email,
    examTitle: row.exam_title
  };
  mapped.remainingSeconds = computeRemainingSeconds(mapped);
  return mapped;
}

async function findById(attemptId) {
  const res = await query(
    `SELECT a.*, u.name AS student_name, u.email AS student_email, e.title AS exam_title
     FROM student_attempts a
     JOIN users u ON u.id = a.student_id
     JOIN examinations e ON e.id = a.examination_id
     WHERE a.id = $1`,
    [attemptId]
  );
  return mapAttempt(res.rows[0]);
}

async function findActiveAttempt(examinationId, studentId) {
  const res = await query(
    `SELECT a.*, u.name AS student_name, u.email AS student_email, e.title AS exam_title
     FROM student_attempts a
     JOIN users u ON u.id = a.student_id
     JOIN examinations e ON e.id = a.examination_id
     WHERE a.examination_id = $1 AND a.student_id = $2 AND a.status = 'in_progress'
     LIMIT 1`,
    [examinationId, studentId]
  );
  return mapAttempt(res.rows[0]);
}

async function findLatestAttempt(examinationId, studentId) {
  const res = await query(
    `SELECT a.*, u.name AS student_name, u.email AS student_email, e.title AS exam_title
     FROM student_attempts a
     JOIN users u ON u.id = a.student_id
     JOIN examinations e ON e.id = a.examination_id
     WHERE a.examination_id = $1 AND a.student_id = $2
     ORDER BY a.started_at DESC
     LIMIT 1`,
    [examinationId, studentId]
  );
  return mapAttempt(res.rows[0]);
}

async function createAttempt({ examinationId, studentId, durationMinutes, sessionId = null }) {
  const durationSeconds = Math.max(60, (durationMinutes || 180) * 60);
  const expiresAt = new Date(Date.now() + durationSeconds * 1000);

  const res = await query(
    `INSERT INTO student_attempts (examination_id, student_id, session_id, status, started_at, expires_at, remaining_time)
     VALUES ($1, $2, $3, 'in_progress', NOW(), $4, $5)
     RETURNING *`,
    [examinationId, studentId, sessionId, expiresAt.toISOString(), durationSeconds]
  );
  return findById(res.rows[0].id);
}

/**
 * Idempotent answer save using ON CONFLICT (attempt_id, question_id).
 */
async function saveAnswer({ attemptId, questionId, answerData }) {
  const res = await query(
    `INSERT INTO answers (attempt_id, question_id, answer_data, saved_at)
     VALUES ($1, $2, $3::jsonb, NOW())
     ON CONFLICT (attempt_id, question_id)
     DO UPDATE SET answer_data = EXCLUDED.answer_data, saved_at = NOW()
     RETURNING id, attempt_id AS "attemptId", question_id AS "questionId",
               answer_data AS "answerData", saved_at AS "savedAt"`,
    [attemptId, questionId, JSON.stringify(answerData)]
  );
  return res.rows[0];
}

async function getAnswersForAttempt(attemptId) {
  const res = await query(
    `SELECT id, attempt_id AS "attemptId", question_id AS "questionId",
            answer_data AS "answerData", saved_at AS "savedAt"
     FROM answers
     WHERE attempt_id = $1`,
    [attemptId]
  );
  return res.rows;
}

/**
 * Idempotent submission: grades MCQs against questions.correct_answer inside a transaction.
 */
async function submitAttempt(attemptId, { forceTerminate = false } = {}) {
  const client = await getClient();
  try {
    await client.query('BEGIN');

    const attemptRes = await client.query(
      `SELECT * FROM student_attempts WHERE id = $1 FOR UPDATE`,
      [attemptId]
    );
    const attempt = attemptRes.rows[0];
    if (!attempt) {
      await client.query('ROLLBACK');
      return null;
    }

    // Idempotent: if already submitted or terminated, return current state
    if (attempt.status === 'submitted' || attempt.status === 'terminated') {
      await client.query('COMMIT');
      return findById(attemptId);
    }

    const qRes = await client.query(
      `SELECT id, marks, correct_answer, question_type
       FROM questions
       WHERE examination_id = $1`,
      [attempt.examination_id]
    );
    const aRes = await client.query(
      `SELECT question_id, answer_data FROM answers WHERE attempt_id = $1`,
      [attemptId]
    );

    const answerMap = new Map(aRes.rows.map((r) => [r.question_id, r.answer_data]));
    let score = 0;
    let maxScore = 0;

    for (const q of qRes.rows) {
      maxScore += q.marks || 0;
      const submitted = answerMap.get(q.id);
      const selected = submitted && typeof submitted === 'object' ? submitted.selected : submitted;
      if (selected !== undefined && selected !== null && String(selected) === String(q.correct_answer)) {
        score += q.marks || 0;
      }
    }

    const nextStatus = forceTerminate ? 'terminated' : 'submitted';
    const remainingSec = computeRemainingSeconds({
      status: attempt.status,
      expiresAt: attempt.expires_at,
      remainingTime: attempt.remaining_time
    });

    await client.query(
      `UPDATE student_attempts
       SET status = $2, submitted_at = NOW(), remaining_time = $3, score = $4, max_score = $5
       WHERE id = $1`,
      [attemptId, nextStatus, remainingSec, score, maxScore]
    );

    await client.query('COMMIT');
    return findById(attemptId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function listSubmissionsByExam(examinationId) {
  const res = await query(
    `SELECT a.*, u.name AS student_name, u.email AS student_email, e.title AS exam_title
     FROM student_attempts a
     JOIN users u ON u.id = a.student_id
     JOIN examinations e ON e.id = a.examination_id
     WHERE a.examination_id = $1
     ORDER BY a.started_at DESC`,
    [examinationId]
  );
  return res.rows.map(mapAttempt);
}

module.exports = {
  findById,
  findActiveAttempt,
  findLatestAttempt,
  createAttempt,
  saveAnswer,
  getAnswersForAttempt,
  submitAttempt,
  listSubmissionsByExam,
  computeRemainingSeconds
};
