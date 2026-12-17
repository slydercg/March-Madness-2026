// Central configuration. Every secret comes from the environment; nothing is hardcoded.
const env = process.env;
const isProd = env.NODE_ENV === 'production';
const onCloudflare = env.RUNTIME === 'cloudflare';

function list(v, fallback) {
  return (v ? v.split(',') : fallback).map(s => s.trim()).filter(Boolean);
}

export const config = {
  isProd,
  // Set by the Worker entry (worker/src/index.js); Node never sets it.
  onCloudflare,
  appleAppId: env.APPLE_APP_ID || null,
  port: Number(env.PORT || 8787),
  dbPath: env.DB_PATH || (isProd ? '/data/pool.db' : './data/pool.db'),
  // Public HTTPS origin of the web app, e.g. https://playsquarespool.com.
  publicOrigin: env.PUBLIC_ORIGIN || 'http://localhost:8787',
  // Origins allowed to make credentialed mutating requests. The iOS app uses
  // bearer tokens, so its capacitor:// origin only needs read+bearer access.
  allowedOrigins: list(env.ALLOWED_ORIGINS, ['http://localhost:8787', 'capacitor://localhost']),
  // WebAuthn relying party. rpID must be the registrable domain the passkeys bind to
  // and must match the iOS Associated Domains `webcredentials:` entry.
  rpID: env.WEBAUTHN_RP_ID || 'localhost',
  rpName: env.WEBAUTHN_RP_NAME || 'Squares Pool',
  sessionDays: Number(env.SESSION_DAYS || 30),
  sessionAbsoluteDays: Number(env.SESSION_ABSOLUTE_DAYS || 90),
  // On Cloudflare there is no proxy hop to trust: the client IP comes from CF-Connecting-IP.
  trustProxy: onCloudflare ? false : env.TRUST_PROXY || (isProd ? '1' : 'loopback'),
  anthropicModel: env.ANTHROPIC_MODEL || 'claude-opus-5-5',
  // Cloudflare Turnstile on sign-up; both must be set to turn it on.
  turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
  turnstileSecret: env.TURNSTILE_SECRET_KEY || null,
  importEnabled: Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN),
  // Transactional email (password reset). On Cloudflare the Worker's EMAIL binding sends it;
  // on Node, without a sender, messages are logged instead of sent.
  mailFrom: env.MAIL_FROM || 'Squares Pool <no-reply@playsquarespool.com>',
  passwordResetMinutes: Number(env.PASSWORD_RESET_MINUTES || 30),
  // Apple Push Notification service (token-based auth). All four must be set to send.
  apns: {
    teamId: env.APNS_TEAM_ID || null,
    keyId: env.APNS_KEY_ID || null,
    privateKey: env.APNS_PRIVATE_KEY || null,   // the .p8 file's PEM contents
    bundleId: env.APNS_BUNDLE_ID || 'com.playsquarespool.app',
    sandbox: env.APNS_SANDBOX === '1',          // development builds use the sandbox gateway
  },
  // Optional override for the tournament year (testing only).
  seasonOverride: env.SEASON_OVERRIDE ? Number(env.SEASON_OVERRIDE) : null,
  // Optional fixed clock for local testing of lock behaviour (ISO string).
  nowOverride: env.NOW_OVERRIDE || null,
};

export function now() {
  return config.nowOverride ? new Date(config.nowOverride) : new Date();
}

if (isProd) {
  if (config.publicOrigin.startsWith('http://')) {
    throw new Error('PUBLIC_ORIGIN must be https in production');
  }
  if (config.rpID === 'localhost') {
    throw new Error('WEBAUTHN_RP_ID must be set in production');
  }
}
