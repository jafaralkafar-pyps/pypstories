/**
 * Copy and decisions for sign-up and resend-verification.
 * Does not send email.
 */

const { resendCooldown } = require('./verification-cooldown');

const REGISTER_SENT_MESSAGE = 'Account created. Please check your email (and spam/junk folder) to verify your account.';
const REGISTER_FAILED_MESSAGE = 'Account created, but we could not send the verification email. Use Resend, and check your spam/junk folder.';
const RESEND_MESSAGE = 'If an account exists and still needs verification, a verification email has been sent. Check your inbox and spam/junk folder. If you just requested one, wait a minute before trying again.';

function registerResult(email, emailSent) {
  const sent = !!emailSent;
  return {
    success: true,
    message: sent ? REGISTER_SENT_MESSAGE : REGISTER_FAILED_MESSAGE,
    requiresVerification: true,
    email: String(email || '').toLowerCase(),
    email_sent: sent,
  };
}

function resendBody() {
  return { success: true, message: RESEND_MESSAGE };
}

function planResend(user, nowMs) {
  const body = resendBody();
  if (!user || user.email_verified) return { status: 200, body, send: false };
  const cooldown = resendCooldown(user.verification_sent_at, nowMs);
  if (!cooldown.allowed) return { status: 200, body, send: false };
  return { status: 200, body, send: true };
}

module.exports = {
  REGISTER_SENT_MESSAGE,
  REGISTER_FAILED_MESSAGE,
  RESEND_MESSAGE,
  registerResult,
  planResend,
};
