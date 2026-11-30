const { query } = require('../db/pool');

async function findByEmail(email) {
  if (!email) return null;
  const normalized = email.toLowerCase().trim();
  const res = await query(
    'SELECT id, firebase_uid, name, email, role, status, created_at, updated_at FROM users WHERE email = $1',
    [normalized]
  );
  return res.rows[0] || null;
}

async function findById(id) {
  const res = await query(
    'SELECT id, firebase_uid, name, email, role, status, created_at, updated_at FROM users WHERE id = $1',
    [id]
  );
  return res.rows[0] || null;
}

/**
 * Finds an existing user or registers a new student user.
 * New self-service registrations are always assigned the 'student' role.
 */
async function findOrCreateUser(email, defaultName = '', firebaseUid = null) {
  const normalized = email.toLowerCase().trim();
  const existing = await findByEmail(normalized);
  if (existing) {
    return existing;
  }

  const name = (defaultName || normalized.split('@')[0]).trim();
  const res = await query(
    `INSERT INTO users (firebase_uid, name, email, role, status)
     VALUES ($1, $2, $3, 'student', 'active')
     ON CONFLICT (email) DO UPDATE SET updated_at = NOW()
     RETURNING id, firebase_uid, name, email, role, status, created_at, updated_at`,
    [firebaseUid, name, normalized]
  );
  return res.rows[0];
}

module.exports = {
  findByEmail,
  findById,
  findOrCreateUser
};
