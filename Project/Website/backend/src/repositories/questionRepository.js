const { query } = require('../db/pool');

/**
 * Public question list for students (explicitly omits correct_answer).
 */
async function listPublicByExam(examinationId) {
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

/**
 * Staff question list (includes correct_answer for admin/invigilator management).
 */
async function listForStaff(examinationId) {
  const res = await query(
    `SELECT id, examination_id AS "examinationId", question_text AS "questionText",
            question_type AS "questionType", marks, options, correct_answer AS "correctAnswer",
            order_index AS "orderIndex"
     FROM questions
     WHERE examination_id = $1
     ORDER BY order_index ASC, id ASC`,
    [examinationId]
  );
  return res.rows;
}

async function createQuestion({
  examinationId,
  questionText,
  questionType = 'mcq',
  marks = 4,
  options = [],
  correctAnswer,
  orderIndex = 0
}) {
  const res = await query(
    `INSERT INTO questions (examination_id, question_text, question_type, marks, options, correct_answer, order_index)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     RETURNING id, examination_id AS "examinationId", question_text AS "questionText",
               question_type AS "questionType", marks, options, correct_answer AS "correctAnswer",
               order_index AS "orderIndex"`,
    [examinationId, questionText.trim(), questionType, marks, JSON.stringify(options), String(correctAnswer), orderIndex]
  );
  return res.rows[0];
}

async function deleteQuestion(examinationId, questionId) {
  const res = await query(
    `DELETE FROM questions
     WHERE id = $1 AND examination_id = $2
     RETURNING id`,
    [questionId, examinationId]
  );
  return res.rows[0] || null;
}

module.exports = {
  listPublicByExam,
  listForStaff,
  createQuestion,
  deleteQuestion
};
