const crypto = require('crypto');
const bcrypt = require('bcryptjs');

// In-memory OTP storage: email -> { hash, expires, attempts, createdAt }
const otpStore = new Map();

// In-memory reset tokens: token -> { email, expires, used }
const resetTokens = new Map();

const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
const MAX_VERIFY_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000; // 1 minute
const RESET_TOKEN_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Generates a cryptographically secure 6-digit numeric OTP.
 */
function generateSecureOTP() {
  const num = crypto.randomInt(100000, 999999);
  return num.toString();
}

/**
 * Hashes OTP using bcrypt
 */
async function hashOTP(otp) {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(otp, salt);
}

/**
 * Verifies OTP against hashed record
 */
async function compareOTP(otp, hash) {
  return bcrypt.compare(otp, hash);
}

/**
 * Registers an OTP request with resend cooldown and attempt tracking
 */
async function createOTPRecord(email) {
  const normalizedEmail = email.toLowerCase().trim();
  const existing = otpStore.get(normalizedEmail);
  const now = Date.now();

  if (existing && (now - existing.createdAt < RESEND_COOLDOWN_MS)) {
    const remainingSeconds = Math.ceil((RESEND_COOLDOWN_MS - (now - existing.createdAt)) / 1000);
    const error = new Error(`Please wait ${remainingSeconds} seconds before requesting a new OTP.`);
    error.status = 429;
    throw error;
  }

  const plainOtp = generateSecureOTP();
  const hashedOtp = await hashOTP(plainOtp);

  otpStore.set(normalizedEmail, {
    hash: hashedOtp,
    expires: now + OTP_EXPIRY_MS,
    attempts: 0,
    createdAt: now
  });

  return plainOtp;
}

/**
 * Verifies OTP and issues a single-use password reset authorization token
 */
async function verifyOTP(email, otp) {
  const normalizedEmail = email.toLowerCase().trim();
  const record = otpStore.get(normalizedEmail);

  if (!record) {
    const err = new Error('No OTP requested for this email or OTP expired.');
    err.status = 400;
    throw err;
  }

  if (Date.now() > record.expires) {
    otpStore.delete(normalizedEmail);
    const err = new Error('OTP has expired. Please request a new one.');
    err.status = 400;
    throw err;
  }

  if (record.attempts >= MAX_VERIFY_ATTEMPTS) {
    otpStore.delete(normalizedEmail);
    const err = new Error('Too many invalid attempts. This OTP has been invalidated for security.');
    err.status = 429;
    throw err;
  }

  record.attempts += 1;
  const isMatch = await compareOTP(otp.trim(), record.hash);

  if (!isMatch) {
    const remaining = MAX_VERIFY_ATTEMPTS - record.attempts;
    const err = new Error(`Invalid OTP. ${remaining} attempts remaining.`);
    err.status = 400;
    throw err;
  }

  // Clear OTP immediately on successful verification (single-use)
  otpStore.delete(normalizedEmail);

  // Issue short-lived, single-use password reset authorization token
  const resetToken = crypto.randomBytes(32).toString('hex');
  resetTokens.set(resetToken, {
    email: normalizedEmail,
    expires: Date.now() + RESET_TOKEN_EXPIRY_MS,
    used: false
  });

  return resetToken;
}

/**
 * Consumes the reset token to complete password reset
 */
function consumeResetToken(resetToken) {
  const record = resetTokens.get(resetToken);
  if (!record) {
    const err = new Error('Invalid or expired password reset token.');
    err.status = 400;
    throw err;
  }

  if (record.used || Date.now() > record.expires) {
    resetTokens.delete(resetToken);
    const err = new Error('Password reset token has expired or already been used.');
    err.status = 400;
    throw err;
  }

  record.used = true;
  resetTokens.delete(resetToken);
  return record.email;
}

module.exports = {
  createOTPRecord,
  verifyOTP,
  consumeResetToken
};
