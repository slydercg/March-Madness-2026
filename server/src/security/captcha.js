// Cloudflare Turnstile check for account creation. Off until both keys are configured,
// so local development and tests run without it. Verification fails closed.
import { config } from '../config.js';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const CAPTCHA_ACTION = 'signup';

export function createCaptcha({ siteKey = config.turnstileSiteKey, secret = config.turnstileSecret, fetchImpl = (...a) => fetch(...a) } = {}) {
  const enabled = Boolean(siteKey && secret);
  return {
    enabled,
    siteKey: enabled ? siteKey : null,
    async verify(token, ip) {
      if (!enabled) return true;
      if (typeof token !== 'string' || !token || token.length > 2048) return false;
      try {
        const body = new URLSearchParams({ secret, response: token });
        if (ip) body.set('remoteip', ip);
        const res = await fetchImpl(SITEVERIFY, { method: 'POST', body, signal: AbortSignal.timeout(8000) });
        const d = await res.json();
        return d.success === true && (!d.action || d.action === CAPTCHA_ACTION);
      } catch {
        return false;
      }
    },
  };
}
