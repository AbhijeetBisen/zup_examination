const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'samadhan-x-jwt-dev-secret-key-change-in-prod-123456';

/**
 * In-memory user store for demo/development before PostgreSQL integration in Phase 2.
 * Stores verified backend-controlled user records with roles.
 */
const usersDb = new Map([
  ['shubh@gmail.com', {
    id: 1,
    email: 'shubh@gmail.com',
    name: 'Shubh',
    role: 'student',
    status: 'active'
  }],
  ['harsh@gmail.com', {
    id: 2,
    email: 'harsh@gmail.com',
    name: 'Harsh',
    role: 'invigilator',
    status: 'active'
  }],
  ['admin@samadhan.com', {
    id: 3,
    email: 'admin@samadhan.com',
    name: 'Admin',
    role: 'admin',
    status: 'active'
  }]
]);

/**
 * Find or register student/user in backend DB
 */
function getOrCreateUser(email, defaultName = '', requestedRole = 'student') {
  const normalized = email.toLowerCase().trim();
  if (usersDb.has(normalized)) {
    return usersDb.get(normalized);
  }
  // New signups default strictly to 'student' unless existing or admin
  const user = {
    id: usersDb.size + 1,
    email: normalized,
    name: defaultName || normalized.split('@')[0],
    role: requestedRole === 'student' ? 'student' : 'student',
    status: 'active'
  };
  usersDb.set(normalized, user);
  return user;
}

function getUser(email) {
  if (!email) return null;
  return usersDb.get(email.toLowerCase().trim()) || null;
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
 * Verifies Bearer JWT or Firebase ID token token payload.
 * Also verifies user existence in backend-trusted DB.
 */
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = getUser(decoded.email);
    if (!user || user.status !== 'active') {
      return res.status(401).json({ error: 'Unauthorized: User does not exist or is inactive' });
    }
    // Set trusted user info from backend data source, never request body
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role
    };
    return next();
  } catch (err) {
    // If it's a simulated Firebase Token in dev/demo mode or standard JWT fails
    if (token.startsWith('firebase-mock-') && process.env.NODE_ENV !== 'production') {
      const email = token.replace('firebase-mock-', '');
      const user = getUser(email);
      if (user) {
        req.user = { id: user.id, email: user.email, name: user.name, role: user.role };
        return next();
      }
    }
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
  usersDb,
  getUser,
  getOrCreateUser,
  generateAuthToken,
  authenticate,
  authorize,
  JWT_SECRET
};
