const jwt = require('jsonwebtoken');
const userRepository = require('../repositories/userRepository');

const JWT_SECRET = process.env.JWT_SECRET || 'samadhan-x-jwt-dev-secret-key-change-in-prod-123456';

async function getOrCreateUser(email, defaultName = '') {
  return userRepository.findOrCreateUser(email, defaultName);
}

async function getUser(email) {
  return userRepository.findByEmail(email);
}

/**
 * Generates an application JWT for an authenticated user.
 */
function generateAuthToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role
    },
    JWT_SECRET,
    { expiresIn: '8h' }
  );
}

/**
 * Authentication middleware.
 * Verifies Bearer JWT and resolves trusted user record from PostgreSQL.
 */
async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await getUser(decoded.email);
    if (!user || user.status !== 'active') {
      return res.status(401).json({ error: 'Unauthorized: User does not exist or is inactive' });
    }
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role
    };
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
  }
}

/**
 * Role-based authorization middleware.
 * Verifies req.user.role against permitted roles.
 */
function authorize(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized: Authentication required' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Forbidden: Access denied. Required role: [${allowedRoles.join(', ')}], Current role: ${req.user.role}`
      });
    }
    next();
  };
}

module.exports = {
  getUser,
  getOrCreateUser,
  generateAuthToken,
  authenticate,
  authorize,
  JWT_SECRET
};
