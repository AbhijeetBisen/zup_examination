const { query } = require('../db/pool');

async function createIncident({
  attemptId = null,
  centerStudentId = null,
  studentName,
  rollNumber = 'Unassigned',
  incidentType = 'general_violation',
  severity = 'medium',
  description,
  evidenceMetadata = {}
}) {
  const res = await query(
    `INSERT INTO proctoring_incidents (
       attempt_id, center_student_id, student_name, roll_number,
       incident_type, severity, description, evidence_metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id, attempt_id AS "attemptId", center_student_id AS "centerStudentId",
               student_name AS name, roll_number AS roll, incident_type AS "incidentType",
               severity, description AS message, evidence_metadata AS "evidenceMetadata",
               occurred_at AS timestamp, review_status AS "reviewStatus"`,
    [
      attemptId,
      centerStudentId,
      studentName,
      rollNumber,
      incidentType,
      severity,
      description,
      JSON.stringify(evidenceMetadata || {})
    ]
  );
  return res.rows[0];
}

async function listIncidents(limit = 50) {
  const res = await query(
    `SELECT id, attempt_id AS "attemptId", center_student_id AS "centerStudentId",
            student_name AS name, roll_number AS roll, incident_type AS "incidentType",
            severity, description AS message, evidence_metadata AS "evidenceMetadata",
            occurred_at AS timestamp, review_status AS "reviewStatus",
            reviewed_by AS "reviewedBy", resolution_notes AS "resolutionNotes"
     FROM proctoring_incidents
     ORDER BY occurred_at DESC
     LIMIT $1`,
    [limit]
  );
  return res.rows;
}

async function reviewIncident(id, { reviewStatus, reviewedBy, resolutionNotes = '' }) {
  const res = await query(
    `UPDATE proctoring_incidents
     SET review_status = $2, reviewed_by = $3, resolution_notes = $4
     WHERE id = $1
     RETURNING id, attempt_id AS "attemptId", center_student_id AS "centerStudentId",
               student_name AS name, roll_number AS roll, incident_type AS "incidentType",
               severity, description AS message, evidence_metadata AS "evidenceMetadata",
               occurred_at AS timestamp, review_status AS "reviewStatus",
               reviewed_by AS "reviewedBy", resolution_notes AS "resolutionNotes"`,
    [id, reviewStatus, reviewedBy, resolutionNotes.trim()]
  );
  return res.rows[0] || null;
}

module.exports = {
  createIncident,
  listIncidents,
  reviewIncident
};
