// Security headers shared by the Node server (via helmet) and the Cloudflare Worker,
// which serves the static client itself and must send the same policy.
import { config } from '../config.js';

export const CSP_DIRECTIVES = {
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
};

export const PERMISSIONS_POLICY = 'camera=(self), geolocation=(), microphone=(), payment=()';

const kebab = s => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

// Plain header map for responses that do not pass through helmet.
export function staticHeaders() {
  const csp = Object.entries(CSP_DIRECTIVES)
    .map(([k, v]) => [kebab(k), ...v].join(' '))
    .join('; ');
  return {
    'Content-Security-Policy': csp,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
    ...(config.isProd && { 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload' }),
  };
}
