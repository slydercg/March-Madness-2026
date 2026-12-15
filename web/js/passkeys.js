// WebAuthn passkeys. Server speaks @simplewebauthn JSON shapes; on the web we
// convert to/from ArrayBuffers ourselves. On iOS (Capacitor) a native plugin
// (ios-plugin/PasskeyPlugin.swift) takes and returns the same JSON shapes,
// because WKWebView's capacitor:// origin can't satisfy WebAuthn's RP ID check.

import { isNative, nativePlugin as getPlugin } from './api.js';

const b64uToBuf = (s) => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
};
const bufToB64u = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const nativePlugin = () => getPlugin('Passkey');

// Native plugin resolves { credential: <JSON shape> }.
function unwrapNative(res) {
  if (!res || !res.credential) throw new Error('Passkey request was cancelled.');
  return res.credential;
}

export function passkeysSupported() {
  if (isNative()) return !!nativePlugin();
  return !!(window.PublicKeyCredential && navigator.credentials);
}

export async function createPasskey(options) {
  if (isNative()) return unwrapNative(await nativePlugin().create({ options }));
  const publicKey = {
    ...options,
    challenge: b64uToBuf(options.challenge),
    user: { ...options.user, id: b64uToBuf(options.user.id) },
    excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
  };
  const cred = await navigator.credentials.create({ publicKey });
  const r = cred.response;
  return {
    id: cred.id,
    rawId: bufToB64u(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufToB64u(r.clientDataJSON),
      attestationObject: bufToB64u(r.attestationObject),
      transports: typeof r.getTransports === 'function' ? r.getTransports() : undefined,
    },
  };
}

export async function getPasskey(options) {
  if (isNative()) return unwrapNative(await nativePlugin().get({ options }));
  const publicKey = {
    ...options,
    challenge: b64uToBuf(options.challenge),
    allowCredentials: (options.allowCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
  };
  const cred = await navigator.credentials.get({ publicKey });
  const r = cred.response;
  return {
    id: cred.id,
    rawId: bufToB64u(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufToB64u(r.clientDataJSON),
      authenticatorData: bufToB64u(r.authenticatorData),
      signature: bufToB64u(r.signature),
      userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined,
    },
  };
}
