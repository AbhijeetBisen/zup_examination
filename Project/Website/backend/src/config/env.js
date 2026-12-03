const DEFAULT_DEV_SECRET = 'samadhan-x-jwt-dev-secret-key-change-in-prod-123456';

function validateEnv() {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const port = parseInt(process.env.PORT || '5000', 10);

  if (Number.isNaN(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT configuration: ${process.env.PORT}`);
  }

  if (nodeEnv === 'production') {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET === DEFAULT_DEV_SECRET) {
      throw new Error('JWT_SECRET must be set to a strong unique secret in production.');
    }
    if (!process.env.DATABASE_URL && (!process.env.PGHOST || !process.env.PGDATABASE || !process.env.PGUSER || !process.env.PGPASSWORD)) {
      throw new Error('PostgreSQL connection configuration (DATABASE_URL or PG* variables) is required in production.');
    }
  }

  return { nodeEnv, port };
}

module.exports = { validateEnv };
