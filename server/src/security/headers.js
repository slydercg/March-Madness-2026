// Security headers shared by the Node server (via helmet) and the Cloudflare Worker,
// which serves the static client itself and must send the same policy.
import { config } from '../config.js';

export const CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  // Turnstile (sign-up CAPTCHA) loads its script and iframe from challenges.cloudflare.com.
  scriptSrc: ["'self'", 'https://challenges.cloudflare.com'],
  frameSrc: ['https://challenges.cloudflare.com'],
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

// Cloudflare adds two scripts to HTML pages on the edge: the Bot Fight Mode JS detection
// loader (inline, then /cdn-cgi/challenge-platform/... on our own origin) and the Web
// Analytics beacon. Cloudflare copies the nonce from our CSP header onto the scripts it
// injects, so a fresh nonce per HTML response lets them run without 'unsafe-inline'.
const EDGE_SCRIPT_SRC = ['https://static.cloudflareinsights.com'];
const EDGE_CONNECT_SRC = ['https://cloudflareinsights.com'];

// Pages the iOS app may embed. Turnstile only runs on the hostnames its widget lists, and
// the app's own pages load from capacitor://localhost, so the app shows the sign-up check
// in a frame of this page, served from our domain. Only the app (and our own pages) may
// frame it.
export const FRAMEABLE_PAGES = new Set(['/captcha-frame.html']);
export const APP_FRAME_ANCESTORS = ["'self'", 'capacitor://localhost'];

// Plain header map for responses that do not pass through helmet. Pass a nonce for HTML,
// and frameable: true for a page in FRAMEABLE_PAGES.
export function staticHeaders({ nonce, frameable = false } = {}) {
  const directives = {
    ...CSP_DIRECTIVES,
    ...(nonce && {
      scriptSrc: [...CSP_DIRECTIVES.scriptSrc, `'nonce-${nonce}'`, ...EDGE_SCRIPT_SRC],
      connectSrc: [...CSP_DIRECTIVES.connectSrc, ...EDGE_CONNECT_SRC],
    }),
    ...(frameable && { frameAncestors: APP_FRAME_ANCESTORS }),
  };
  const csp = Object.entries(directives)
    .map(([k, v]) => [kebab(k), ...v].join(' '))
    .join('; ');
  return {
    'Content-Security-Policy': csp,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    // X-Frame-Options cannot name the app's origin; frame-ancestors above governs instead.
    ...(!frameable && { 'X-Frame-Options': 'SAMEORIGIN' }),
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
    ...(config.isProd && { 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload' }),
  };
}
