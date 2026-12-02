/**
 * One verification email per account per minute.
 */

const RESEND_COOLDOWN_SECONDS = 60;

function resendCooldown(sentAt, nowMs) {
  const now = Number(nowMs) || Date.now();
  if (!sentAt) return { allowed: true, retry_after_seconds: 0 };
  const sent = Date.parse(sentAt);
  if (!Number.isFinite(sent)) return { allowed: true, retry_after_seconds: 0 };
  const elapsed = Math.floor((now - sent) / 1000);
  if (elapsed >= RESEND_COOLDOWN_SECONDS) return { allowed: true, retry_after_seconds: 0 };
  const retry = Math.max(1, RESEND_COOLDOWN_SECONDS - elapsed);
  return { allowed: false, retry_after_seconds: retry };
}

module.exports = { RESEND_COOLDOWN_SECONDS, resendCooldown };
