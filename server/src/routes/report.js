import express from 'express';
import { z } from 'zod';
import { validate, limiters } from '../security/middleware.js';

// The web and iOS clients post uncaught errors here (web/js/errors.js). The strict CSP keeps
// third-party scripts off the page, so the client never talks to Sentry itself: the server
// forwards each report through the same `report` hook as its own errors. Bounded and
// rate-limited; nothing here is trusted beyond being shown in the error tracker.
const Report = z.object({
  message: z.string().trim().min(1).max(500),
  stack: z.string().max(4000).optional(),
  source: z.string().max(200).optional(),      // file:line:col when the browser gives one
  route: z.string().max(200).optional(),       // location.hash at the time
  platform: z.enum(['web', 'native']).default('web'),
  userAgent: z.string().max(300).optional(),
  version: z.string().max(40).optional(),      // client build, when the app knows it
  level: z.enum(['error', 'info']).default('error'), // info: a diagnostic line, not a failure
  detail: z.string().max(1000).optional(),     // free text for diagnostics (kept as context, not parsed as a stack)
});

export class ClientError extends Error {
  constructor(report) {
    super(report.message);
    this.name = 'ClientError';
    this.report = report;
    this.level = report.level || 'error';
    if (report.stack) this.stack = `${this.name}: ${report.message}\n${report.stack}`;
  }
}

export function reportRoutes({ report }) {
  const r = express.Router();
  r.post('/client-errors', limiters.report, (req, res) => {
    const body = validate(Report, req.body);
    const err = new ClientError(body);
    try { report?.(err, { client: true, ...body, userId: req.user?.id || null, ip: undefined }); } catch { /* never fail the client */ }
    if (!report) console[body.level === 'info' ? 'log' : 'error'](`[client-${body.level}] ${body.platform} ${body.route || ''}: ${body.message}${body.detail ? ` (${body.detail})` : ''}`);
    res.status(202).json({ ok: true });
  });
  return r;
}
