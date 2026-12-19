// Uploaded files (today: sponsor logos). Served from our own origin at /media/<key>, so the
// image policy stays 'self'. Keys are random, so responses cache for a long time. On Cloudflare
// the store is the MEDIA R2 bucket; on Node it is a folder on disk; with neither, uploads are off.
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const KEY_RE = /^[a-z]+\/[\w-]+\/[\w-]+\.(jpg|png|webp)$/;
export const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const typeOfKey = key => TYPE[key.split('.').pop()] || 'application/octet-stream';
export const MEDIA_CACHE = 'public, max-age=31536000, immutable';

export function createDiskMedia(root) {
  const path = key => join(root, key);
  return {
    async put(key, bytes) { await mkdir(dirname(path(key)), { recursive: true }); await writeFile(path(key), bytes); },
    async get(key) { try { return { body: await readFile(path(key)), type: typeOfKey(key) }; } catch { return null; } },
    async delete(key) { await unlink(path(key)).catch(() => {}); },
  };
}

export function createBucketMedia(bucket) {
  return {
    async put(key, bytes, type) { await bucket.put(key, bytes, { httpMetadata: { contentType: type, cacheControl: MEDIA_CACHE } }); },
    async get(key) {
      const obj = await bucket.get(key);
      return obj ? { body: obj.body, type: obj.httpMetadata?.contentType || typeOfKey(key) } : null;
    },
    async delete(key) { await bucket.delete(key); },
  };
}

// Response headers for a served file. Images only, never rendered as anything else.
export function mediaHeaders(type) {
  // Sponsor logos are public images; the iOS app draws them onto a canvas (winner cards) from
  // another origin, which needs CORS or the canvas export is refused.
  return { 'Content-Type': type, 'Cache-Control': MEDIA_CACHE, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Access-Control-Allow-Origin': '*' };
}
