const { query } = require('../db/pool');

function mapStudentRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    roll: row.roll,
    seat: row.seat,
    centerId: row.center_id,
    status: row.status,
    match: row.match_score,
    referenceDescriptor: row.reference_descriptor || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function listStudents() {
  const res = await query(
    `SELECT id, center_id, name, roll, seat, status, match_score, reference_descriptor, created_at, updated_at
     FROM center_students
     ORDER BY id ASC`
  );
  return res.rows.map(mapStudentRow);
}

async function findById(id) {
  const res = await query(
    `SELECT id, center_id, name, roll, seat, status, match_score, reference_descriptor, created_at, updated_at
     FROM center_students
     WHERE id = $1`,
    [id]
  );
  return mapStudentRow(res.rows[0]);
}

async function findByNameInsensitive(name) {
  if (!name) return null;
  const res = await query(
    `SELECT id, center_id, name, roll, seat, status, match_score, reference_descriptor
     FROM center_students
     WHERE LOWER(name) = LOWER($1)
     LIMIT 1`,
    [name.trim()]
  );
  return mapStudentRow(res.rows[0]);
}

async function createStudent({ name, roll, seat, centerId, matchScore }) {
  const res = await query(
    `INSERT INTO center_students (center_id, name, roll, seat, status, match_score)
     VALUES ($1, $2, $3, $4, 'pending', $5)
     RETURNING id, center_id, name, roll, seat, status, match_score, reference_descriptor, created_at, updated_at`,
    [centerId, name.trim(), roll.trim().toUpperCase(), seat.trim().toUpperCase(), matchScore]
  );
  return mapStudentRow(res.rows[0]);
}

async function updateStudentStatus(id, status) {
  const res = await query(
    `UPDATE center_students
     SET status = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING id, center_id, name, roll, seat, status, match_score, reference_descriptor, created_at, updated_at`,
    [id, status]
  );
  return mapStudentRow(res.rows[0]);
}

async function updateStudent(id, fields) {
  const updates = [];
  const values = [];
  let idx = 1;

  if (fields.name !== undefined) {
    updates.push(`name = $${idx++}`);
    values.push(fields.name.trim());
  }
  if (fields.roll !== undefined) {
    updates.push(`roll = $${idx++}`);
    values.push(fields.roll.trim().toUpperCase());
  }
  if (fields.seat !== undefined) {
    updates.push(`seat = $${idx++}`);
    values.push(fields.seat.trim().toUpperCase());
  }
  if (fields.status !== undefined) {
    updates.push(`status = $${idx++}`);
    values.push(fields.status);
  }
  if (fields.referenceDescriptor !== undefined) {
    updates.push(`reference_descriptor = $${idx++}::jsonb`);
    values.push(JSON.stringify(fields.referenceDescriptor));
  }

  if (updates.length === 0) {
    return findById(id);
  }

  updates.push('updated_at = NOW()');
  values.push(id);

  const res = await query(
    `UPDATE center_students
     SET ${updates.join(', ')}
     WHERE id = $${idx}
     RETURNING id, center_id, name, roll, seat, status, match_score, reference_descriptor, created_at, updated_at`,
    values
  );
  return mapStudentRow(res.rows[0]);
}

async function deleteStudent(id) {
  const res = await query(
    `DELETE FROM center_students
     WHERE id = $1
     RETURNING id, center_id, name, roll, seat, status, match_score, reference_descriptor`,
    [id]
  );
  return mapStudentRow(res.rows[0]);
}

module.exports = {
  listStudents,
  findById,
  findByNameInsensitive,
  createStudent,
  updateStudentStatus,
  updateStudent,
  deleteStudent
};
