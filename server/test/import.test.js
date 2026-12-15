import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importBoardImage, sniffImageType, cleanName } from '../src/services/boardImport.js';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
const stub = (payload, stop_reason = 'end_turn') => {
  const calls = [];
  return {
    calls,
    beta: { messages: { create: async req => { calls.push(req); return { stop_reason, content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }] }; } } },
  };
};
const grid = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => `N${r}${c}`));

test('sends the image with a JSON-schema output format and refusal fallback', async () => {
  const s = stub({ grid, winDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], loseDigits: null, axesSwapped: false, confidence: 0.9, notes: '' });
  const out = await importBoardImage({ buffer: png, mediaType: 'image/png' }, { anthropic: s });
  const req = s.calls[0];
  assert.equal(req.model, 'claude-opus-5-5');
  assert.equal(req.fallbacks, 'default');
  assert.equal(req.output_config.format.type, 'json_schema');
  assert.equal(req.messages[0].content[0].type, 'image');
  assert.equal(out.grid[3][4], 'N34');
  assert.equal(out.loseDigits, null);
});

test('invalid digit axis degrades to null; malformed grid is rejected', async () => {
  const s = stub({ grid, winDigits: [1, 1, 2, 3, 4, 5, 6, 7, 8, 9], loseDigits: [0, 1, 2], axesSwapped: false, confidence: 0.4, notes: 'blurry' });
  const out = await importBoardImage({ buffer: png, mediaType: 'image/png' }, { anthropic: s });
  assert.equal(out.winDigits, null);
  assert.equal(out.loseDigits, null);
  const bad = stub({ grid: grid.slice(0, 9), winDigits: null, loseDigits: null, axesSwapped: false, confidence: 1, notes: '' });
  await assert.rejects(importBoardImage({ buffer: png, mediaType: 'image/png' }, { anthropic: bad }), /unexpected result/);
  await assert.rejects(importBoardImage({ buffer: png, mediaType: 'image/png' }, { anthropic: stub('', 'refusal') }), /could not be processed/);
});

test('magic-byte sniffing and name cleaning', () => {
  assert.equal(sniffImageType(png), 'image/png');
  assert.equal(sniffImageType(Buffer.from('GIF89a........')), null);
  assert.equal(cleanName('  Jess​   Murphy‮ '), 'Jess Murphy');
});
