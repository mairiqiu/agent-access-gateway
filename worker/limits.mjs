// Runtime knobs are optional. Invalid/partial/non-canonical values always
// return documented defaults; ordinary deployment preserves Worker settings.
function bounded(value, fallback, min, max) {
  if (
    typeof value !== "string" ||
    !/^[1-9][0-9]{0,5}$/.test(value) ||
    value.trim() !== value
  )
    return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
}
export const pendingDeviceLimit = (env) =>
  bounded(env.PENDING_DEVICE_LIMIT, 100, 1, 10000);
export const auditLogLimit = (env) =>
  bounded(env.AUDIT_LOG_LIMIT, 10000, 1, 100000);
export const auditRetentionDays = (env) =>
  bounded(env.AUDIT_LOG_RETENTION_DAYS, 30, 1, 365);
export const pairRetentionHours = (env) =>
  bounded(env.PAIR_RETENTION_HOURS, 24, 1, 168);
export const grantRetentionHours = (env) =>
  bounded(env.GRANT_RETENTION_HOURS, 168, 1, 720);
