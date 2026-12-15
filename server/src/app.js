import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { authenticate, csrfGuard, errorHandler, limiters, HttpError } from './security/middleware.js';
import { authRoutes } from './routes/auth.js';
import { boardRoutes } from './routes/boards.js';
import { createBoardStore } from './services/boards.js';
import { createTournamentService } from './services/tournament.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = path.resolve(here, '../../web');

export function createApp({ db, tournament = createTournamentService() }) {
  const app = express();
  const boards = createBoardStore(db, tournament);

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://a.espncdn.com'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.isProd && { upgradeInsecureRequests: [] }),
      },
    },
    strictTransportSecurity: config.isProd ? { maxAge: 63072000, includeSubDomains: true, preload: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginEmbedderPolicy: false, // ESPN logos are cross-origin images
  }));
  app.use((_req, res, next) => {
    res.set('Permissions-Policy', 'camera=(self), geolocation=(), microphone=(), payment=()');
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

  // Apple App Site Association — enables passkeys (webcredentials) for the iOS app.
  app.get('/.well-known/apple-app-site-association', (_req, res) => {
    const appId = process.env.APPLE_APP_ID; // e.g. ABCDE12345.org.highlandhornets.pool
    if (!appId) return res.sendStatus(404);
    res.json({ webcredentials: { apps: [appId] } });
  });

  app.use('/api', limiters.api, express.json({ limit: '64kb' }), authenticate(db), csrfGuard);
  app.use('/api/auth', authRoutes({ db, boards }));
  app.use('/api', boardRoutes({ db, boards, tournament }));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found', 'Not found.')));

  app.use(express.static(WEB_ROOT, {
    index: 'index.html',
    setHeaders(res, file) {
      res.set('Cache-Control', file.endsWith('index.html') ? 'no-cache' : 'public, max-age=300');
    },
  }));

  app.use(errorHandler);
  return app;
}
