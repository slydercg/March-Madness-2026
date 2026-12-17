// Apple Push Notification service, token-based (JWT) authentication over the HTTP/2 API.
// Works on Node 22 and in Workers: the JWT is signed with WebCrypto (ES256) and the request
// is a plain fetch. APNs requires HTTP/2; Node's fetch speaks it and so does the Workers runtime
// to origins that negotiate it. docs/PUSH.md records how the production gateway was verified.
import { config } from '../config.js';

const GATEWAY = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
const TOKEN_TTL_MS = 50 * 60e3; // Apple accepts a provider token for 60 minutes

const b64url = (buf) => Buffer.from(buf).toString('base64url');

async function importKey(pem) {
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  return crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

export function createApnsSender({ apns = config.apns, fetchImpl = (...a) => fetch(...a), clock = () => Date.now() } = {}) {
  const enabled = Boolean(apns.teamId && apns.keyId && apns.privateKey && apns.bundleId);
  const gateway = apns.sandbox ? GATEWAY.sandbox : GATEWAY.production;
  let key = null, jwt = null, jwtAt = 0;

  async function providerToken() {
    if (jwt && clock() - jwtAt < TOKEN_TTL_MS) return jwt;
    key ??= await importKey(apns.privateKey);
    const header = b64url(JSON.stringify({ alg: 'ES256', kid: apns.keyId }));
    const claims = b64url(JSON.stringify({ iss: apns.teamId, iat: Math.floor(clock() / 1000) }));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(`${header}.${claims}`));
    jwt = `${header}.${claims}.${b64url(sig)}`; // WebCrypto gives the raw r||s signature JWS wants
    jwtAt = clock();
    return jwt;
  }

  return {
    enabled,
    platform: 'ios',
    /**
     * Deliver one alert. Resolves { ok } or { ok: false, invalidToken, error }.
     * invalidToken means Apple says the device is gone (uninstalled): stop sending to it.
     */
    async send(device, { title, body, url, collapseId }) {
      if (!enabled) return { ok: false, error: 'apns_not_configured' };
      const payload = { aps: { alert: { title, body }, sound: 'default', 'thread-id': collapseId || 'squares' }, url };
      const headers = {
        authorization: `bearer ${await providerToken()}`,
        'apns-topic': apns.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(clock() / 1000) + 6 * 3600),
      };
      if (collapseId) headers['apns-collapse-id'] = collapseId.slice(0, 64);
      let res;
      try {
        res = await fetchImpl(`${gateway}/3/device/${device.token}`, {
          method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000),
        });
      } catch (e) {
        return { ok: false, error: `network:${e?.message || e}` };
      }
      if (res.status === 200) return { ok: true };
      let reason = '';
      try { reason = (await res.json()).reason || ''; } catch { /* no body */ }
      if (res.status === 403 && reason === 'ExpiredProviderToken') { jwt = null; }
      const invalidToken = res.status === 410 || ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(reason);
      return { ok: false, invalidToken, error: `${res.status}:${reason || 'unknown'}` };
    },
  };
}
