const { query } = require('../db/pool');

async function logAction({ actorId = null, action, resourceType, resourceId = null, metadata = {} }) {
  try {
    await query(
      `INSERT INTO audit_logs (actor_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [actorId, action, resourceType, resourceId ? String(resourceId) : null, JSON.stringify(metadata)]
    );
  } catch (err) {
    // Audit logging should not crash primary request flow, but must be logged
    console.error('Audit log write failed:', err.message);
  }
}

module.exports = {
  logAction
};
