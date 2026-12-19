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
  // Uploaded files on Node (sponsor logos); Cloudflare uses the MEDIA R2 bucket instead.
  mediaDir: env.MEDIA_DIR || (isProd ? '/data/media' : './data/media'),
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
  // Photo imports per UTC day; each one is a paid model call (docs/API.md → import-image).
  importDailyPerUser: Number(env.IMPORT_DAILY_PER_USER || 8),
  importDailyPerBoard: Number(env.IMPORT_DAILY_PER_BOARD || 4),
  // Transactional email (password reset). On Cloudflare the Worker's EMAIL binding sends it;
  // on Node, without a sender, messages are logged instead of sent.
  mailFrom: env.MAIL_FROM || 'Squares Pool <no-reply@playsquarespool.com>',
  passwordResetMinutes: Number(env.PASSWORD_RESET_MINUTES || 30),
  emailVerifyHours: Number(env.EMAIL_VERIFY_HOURS || 24),
  // When set, an unverified account cannot create a share link (docs/SECURITY.md). Off by
  // default until the mailer can reach every address (Workers Paid); until then the app only
  // nudges people to verify.
  requireVerifiedEmail: env.REQUIRE_VERIFIED_EMAIL === '1',
  // Free text shown at the top of the public status page (#/status) during an incident.
  statusNotice: (env.STATUS_NOTICE || '').trim() || null,
  // Apple Push Notification service (token-based auth). All four must be set to send.
  apns: {
    teamId: env.APNS_TEAM_ID || null,
    keyId: env.APNS_KEY_ID || null,
    privateKey: env.APNS_PRIVATE_KEY || null,   // the .p8 file's PEM contents
    bundleId: env.APNS_BUNDLE_ID || 'com.playsquarespool.app',
    sandbox: env.APNS_SANDBOX === '1',          // development builds use the sandbox gateway
  },
  // Advertising (docs/ADS.md). House ads we sell ourselves come from HOUSE_ADS, a JSON array.
  // Google AdSense runs on the website only, and only when both values are set; the native app
  // never loads it (Google's policy keeps AdSense out of app web views).
  ads: {
    adsenseClient: /^ca-pub-\d{6,}$/.test(env.ADSENSE_CLIENT || '') ? env.ADSENSE_CLIENT : null,
    adsenseSlot: /^\d{6,}$/.test(env.ADSENSE_SLOT || '') ? env.ADSENSE_SLOT : null,
    houseAdsJson: env.HOUSE_ADS || '',
  },
  // Paid upgrades (docs/PURCHASES.md). The website checks out through Stripe; the iOS app buys
  // through the App Store and the server confirms the transaction with Apple. Each side is
  // switched on only when its settings are present; until then the upgrade card says "not
  // available yet" and nothing can be bought.
  purchases: {
    priceLabel: (env.ADFREE_PRICE_LABEL || '$4.99').trim(),
    brandedPriceLabel: (env.BRANDED_PRICE_LABEL || '$149').trim(),
    stripe: {
      secretKey: env.STRIPE_SECRET_KEY || null,
      priceAdFree: env.STRIPE_PRICE_ADFREE || null,        // price_... for the ad-free board
      priceBranded: env.STRIPE_PRICE_BRANDED || null,      // price_... for activating a branded board (per event)
      webhookSecret: env.STRIPE_WEBHOOK_SECRET || null,     // whsec_... (optional; the return visit confirms too)
    },
    apple: {
      issuerId: env.APPLE_IAP_ISSUER_ID || null,            // App Store Connect API key: issuer
      keyId: env.APPLE_IAP_KEY_ID || null,                  // ... key id
      privateKey: env.APPLE_IAP_PRIVATE_KEY || null,        // ... the .p8 file's PEM contents
      bundleId: env.APNS_BUNDLE_ID || 'com.playsquarespool.app',
      productAdFree: env.APPLE_PRODUCT_ADFREE || 'com.playsquarespool.app.adfree_board',
    },
  },
  // Accounts allowed to read site-wide ad statistics (GET /api/ads/stats).
  ownerEmails: list(env.OWNER_EMAILS, []).map(s => s.toLowerCase()),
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
