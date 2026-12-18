import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createImportQuota } from '../src/services/importQuota.js';

test('imports are capped per board and per user per day, and the count resets the next day', () => {
  const db = openDb(':memory:');
  const q = createImportQuota(db, { perUser: 5, perBoard: 2 });
  assert.deepEqual(q.remaining('u1', 'b1'), { user: 5, board: 2, perUser: 5, perBoard: 2 });
  assert.deepEqual(q.take('u1', 'b1'), { user: 4, board: 1, perUser: 5, perBoard: 2 });
  q.take('u1', 'b1');
  assert.throws(() => q.take('u1', 'b1'), e => e.status === 429 && /This board has used its 2/.test(e.message));
  // Another board of the same user still works until the user cap is reached.
  q.take('u1', 'b2'); q.take('u1', 'b2'); q.take('u1', 'b3');
  assert.throws(() => q.take('u1', 'b4'), e => e.status === 429 && /You've used your 5/.test(e.message));
  assert.deepEqual(q.remaining('u1', 'b4'), { user: 0, board: 2, perUser: 5, perBoard: 2 });
  // A co-admin on the capped board is stopped by the board cap, not the user cap.
  assert.throws(() => q.take('u2', 'b1'), e => /This board/.test(e.message));
  // Yesterday's attempts do not count today; pruning drops old rows.
  db.prepare("UPDATE import_attempts SET at = ? WHERE user_id = 'u1'").run(new Date(Date.now() - 2 * 86400e3).toISOString());
  assert.equal(q.remaining('u1', 'b1').board, 2);
  q.prune(1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM import_attempts').get().n, 0);
});
