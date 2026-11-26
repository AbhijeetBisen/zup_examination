/**
 * Centralized request validation helpers
 */

function validateString(val, fieldName, { min = 1, max = 255 } = {}) {
  if (typeof val !== 'string' || val.trim().length < min || val.trim().length > max) {
    return `${fieldName} must be a valid string between ${min} and ${max} characters.`;
  }
  return null;
}

function validateEmail(email) {
  if (typeof email !== 'string') return 'Email must be a string.';
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!re.test(email.trim())) return 'Invalid email address format.';
  return null;
}

function validateStudentPayload(body, isUpdate = false) {
  const allowedKeys = ['name', 'roll', 'seat', 'status', 'referenceDescriptor'];
  const keys = Object.keys(body);
  for (const k of keys) {
    if (!allowedKeys.includes(k)) {
      return `Unexpected field '${k}' is not allowed in student data.`;
    }
  }

  if (!isUpdate || body.name !== undefined) {
    const err = validateString(body.name, 'name', { min: 2, max: 100 });
    if (err) return err;
  }

  if (!isUpdate || body.roll !== undefined) {
    const err = validateString(body.roll, 'roll', { min: 2, max: 50 });
    if (err) return err;
  }

  if (!isUpdate || body.seat !== undefined) {
    const err = validateString(body.seat, 'seat', { min: 1, max: 20 });
    if (err) return err;
  }

  if (body.status !== undefined) {
    const validStatuses = ['pending', 'verified', 'flagged'];
    if (!validStatuses.includes(body.status)) {
      return `Status must be one of: ${validStatuses.join(', ')}`;
    }
  }

  if (body.referenceDescriptor !== undefined) {
    if (!Array.isArray(body.referenceDescriptor) || body.referenceDescriptor.length !== 128) {
      return 'referenceDescriptor must be a 128-dimensional numeric array.';
    }
  }

  return null;
}

module.exports = {
  validateString,
  validateEmail,
  validateStudentPayload
};
