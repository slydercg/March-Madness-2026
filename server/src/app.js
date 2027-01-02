import express from 'express';
import helmet from 'helmet';
import { config } from './config.js';
import { authenticate, csrfGuard, errorHandler, limiters, HttpError } from './security/middleware.js';
import { CSP_DIRECTIVES, PERMISSIONS_POLICY, FRAMEABLE_PAGES, APP_FRAME_ANCESTORS } from './security/headers.js';
import { authRoutes } from './routes/auth.js';
import { createCaptcha } from './security/captcha.js';
import { boardRoutes } from './routes/boards.js';
import { createBoardStore } from './services/boards.js';
import { createFeedService } from './services/feeds.js';
import { createMailer } from './services/mail.js';
import { createUpdatesService } from './services/updates.js';
import { createGroupStore } from './services/groups.js';
import { createPickemStore } from './services/pickem.js';
import { createOnboarding } from './services/onboarding.js';
import { createStats } from './services/stats.js';
import { statsRoutes } from './routes/stats.js';
import { pickemRoutes } from './routes/pickem.js';
import { createPushService } from './services/push.js';
import { pushRoutes } from './routes/push.js';
import { reportRoutes } from './routes/report.js';
import { adsRoutes } from './routes/ads.js';
import { purchaseRoutes, stripeWebhookRoutes } from './routes/purchases.js';
import { createPurchases } from './services/purchases.js';
import { statusRoutes } from './routes/status.js';
import { createAdStats } from './services/ads.js';
import { createDiskMedia, mediaHeaders, KEY_RE } from './services/media.js';

// webRoot: directory of the static client. Pass null on Cloudflare, where Workers
// Assets serves web/ and this app only handles /api, /healthz and /.well-known.
// mail: a mailer from services/mail.js (the Worker passes its EMAIL binding; Node logs instead).
// push: a push service from services/push.js; app.locals.push exposes it to the housekeeping job.
// report(err, context): unexpected server errors and client error reports go here (the Worker
// forwards them to Sentry; Node only logs). context: { method, path, userId } or a client report.
// Node keeps uploads next to the database; set MEDIA_DIR to move them, or 'off' to disable.
function defaultMedia() {
  if (config.onCloudflare || config.mediaDir === 'off') return null;
  return createDiskMedia(config.mediaDir);
}

// The iOS app's App Store page. /app (the printed sheet's QR code, "Get the app" links) sends
// iPhones and iPads there and everyone else to sign-in on the web.
export const APP_STORE_URL = 'https://apps.apple.com/app/squares-pool-live-scores/id6848790424';
export const appLink = (userAgent) => (/iPhone|iPad|iPod/i.test(userAgent || '') ? APP_STORE_URL : '/#/signin');

export function createApp({ db, tournament = createFeedService(), webRoot, captcha = createCaptcha(),
  mail = createMailer(), push = createPushService({ db, tournament }), report = null, media = defaultMedia(), statusExtras = null,
  purchases = null }) {
  const app = express();
  const boards = createBoardStore(db, tournament);
  purchases ??= createPurchases(db);
  const adStats = createAdStats(db);
  const updates = createUpdatesService({ db, tournament, mail, boards });
  const groups = createGroupStore(db, boards, tournament);
  const pickem = createPickemStore(db, tournament, { mail });
  const onboarding = createOnboarding({ db, mail, boards });
  const stats = createStats(db);
  app.locals.stats = stats;
  app.locals.push = push;
  app.locals.updates = updates;
  app.locals.pickem = pickem;
  app.locals.onboarding = onboarding;
  app.locals.boards = boards;
  app.locals.report = report;

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // On Cloudflare the edge sets CF-Connecting-IP (clients cannot override it), and
  // there is no socket address, so rate limiting keys on that header instead.
  if (config.onCloudflare) {
    app.use((req, _res, next) => {
      Object.defineProperty(req, 'ip', { value: req.get('cf-connecting-ip') || 'unknown' });
      next();
    });
  }

  app.use(helmet({
    contentSecurityPolicy: { useDefaults: false, directives: CSP_DIRECTIVES },
    strictTransportSecurity: config.isProd ? { maxAge: 63072000, includeSubDomains: true, preload: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginEmbedderPolicy: false, // ESPN logos are cross-origin images
  }));
  app.use((_req, res, next) => {
    res.set('Permissions-Policy', PERMISSIONS_POLICY);
    next();
  });

  // iOS app (capacitor://localhost) calls the API cross-origin with a bearer token.
  // No cookies are allowed cross-origin, so CORS cannot be used to ride a web session.
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin !== config.publicOrigin && config.allowedOrigins.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With, X-Share-Token');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE');
      res.set('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
  });

  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  // Uploaded files (sponsor logos). On Cloudflare the Worker serves these itself from R2.
  app.get('/media/*key', async (req, res) => {
    const key = [].concat(req.params.key).join('/');
    const f = media && KEY_RE.test(key) ? await media.get(key) : null;
    if (!f) return res.sendStatus(404);
    res.set(mediaHeaders(f.type));
    res.send(Buffer.from(f.body));
  });
  // AdSense ownership proof; only exists once a publisher id is configured (docs/ADS.md).
  app.get('/ads.txt', (_req, res) => {
    if (!config.ads.adsenseClient) return res.sendStatus(404);
    res.type('text/plain').send(`google.com, ${config.ads.adsenseClient.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n`);
  });
  app.get('/app', (req, res) => res.redirect(302, appLink(req.get('user-agent')))); // QR code on the printed sheet

  // RFC 9116: where to report a vulnerability. Expires a year out, recomputed on each request
  // so it is never stale; the policy link is the Security section of the privacy page.
  app.get('/.well-known/security.txt', (_req, res) => {
    const expires = new Date(); expires.setUTCFullYear(expires.getUTCFullYear() + 1); expires.setUTCMonth(0, 1); expires.setUTCHours(0, 0, 0, 0);
    res.type('text/plain').set('Cache-Control', 'public, max-age=86400').send([
      'Contact: mailto:security@playsquarespool.com',
      'Contact: mailto:support@playsquarespool.com',
      `Expires: ${expires.toISOString()}`,
      'Preferred-Languages: en',
      `Canonical: ${config.publicOrigin}/.well-known/security.txt`,
      `Policy: ${config.publicOrigin}/privacy#security`,
      '',
    ].join('\n'));
  });

  // Apple App Site Association — enables passkeys (webcredentials) for the iOS app.
  app.get('/.well-known/apple-app-site-association', (_req, res) => {
    const appId = config.appleAppId; // e.g. ABCDE12345.com.playsquarespool.app
    if (!appId) return res.sendStatus(404);
    res.json({ webcredentials: { apps: [appId] } });
  });

  // Provider webhooks come from other servers, without our CSRF header: verified by signature
  // instead, over the raw body, and mounted ahead of the guard.
  app.use('/api/webhooks', limiters.api, express.json({ limit: '256kb', verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }),
    stripeWebhookRoutes({ purchases }));
  app.use('/api', limiters.api, express.json({ limit: '64kb' }), authenticate(db), csrfGuard);
  app.use('/api/auth', authRoutes({ db, boards, captcha, mail, onboarding }));
  app.use('/api', pushRoutes({ push, boards }));
  app.use('/api', reportRoutes({ report }));
  app.use('/api', boardRoutes({ db, boards, tournament, push, adStats, media, updates, groups, captcha }));
  app.use('/api', pickemRoutes({ pickem }));
  app.use('/api', statsRoutes({ stats }));
  app.use('/api', adsRoutes({ boards, adStats }));
  app.use('/api', purchaseRoutes({ boards, purchases }));
  app.use('/api', statusRoutes({ db, tournament, mail, push, extras: statusExtras }));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found', 'Not found.')));

  // The iOS app frames these pages (see headers.js): same policy, but the app may embed them.
  if (webRoot) app.use((req, res, next) => {
    if (!FRAMEABLE_PAGES.has(req.path)) return next();
    const csp = res.get('Content-Security-Policy') || '';
    res.set('Content-Security-Policy', csp.replace(/frame-ancestors [^;]*/, 'frame-ancestors ' + APP_FRAME_ANCESTORS.join(' ')));
    res.removeHeader('X-Frame-Options');
    next();
  });
  if (webRoot) app.use(express.static(webRoot, {
    index: 'index.html',
    extensions: ['html'], // /privacy serves privacy.html
    setHeaders(res, file) {
      res.set('Cache-Control', file.endsWith('index.html') ? 'no-cache' : 'public, max-age=300');
    },
  }));

  app.use(errorHandler);
  return app;
}
