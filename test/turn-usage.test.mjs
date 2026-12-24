import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordTurn, readTurnUsage } from '../src/data/turn-usage.mjs';
import { readJsonSafe, writeJsonAtomic } from '../src/core/paths.mjs';
import { readTelemetry } from '../src/statusline/index.mjs';

const Database = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;

test('CC Switch counts one turn, excludes cache from In and weights eligible generation times', { skip: !Database }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'bcc-usage-'));
  const path = join(dir, 'test.db');
  const file = join(dir, 'turn.json');
  const db = new Database(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`CREATE TABLE proxy_request_logs (
    session_id TEXT, app_type TEXT, data_source TEXT, status_code INTEGER,
    created_at INTEGER, input_tokens INTEGER, output_tokens INTEGER,
    cache_read_tokens INTEGER, cache_creation_tokens INTEGER,
    latency_ms INTEGER, first_token_ms INTEGER)`);
  const add = db.prepare('INSERT INTO proxy_request_logs VALUES (?,?,?,?,unixepoch(),10,?,80,10,?,?)');
  const submit = { hook_event_name: 'UserPromptSubmit', session_id: 's' };
  add.run('s', 'claude', 'proxy', 200, 555, 3000, 200);
  recordTurn(submit, file, path);
  const turn = readJsonSafe(file);
  add.run('x', 'claude', 'proxy', 200, 888, 2000, 0);
  add.run('s', 'claude', 'proxy', 500, 777, 2000, 0);
  add.run('s', 'claude', 'session', 200, 666, 2000, 0);
  assert.equal(readTurnUsage('s', turn, path), null);
  add.run('s', 'claude', 'proxy', 200, 50, 300, 100);
  assert.equal(readTurnUsage('s', turn, path).tps, null);
  add.run('s', 'claude', 'proxy', 200, 200, 1200, 200);
  add.run('s', 'claude', 'proxy', 200, 100, 2100, 100);
  add.run('s', 'claude', 'proxy', 200, 100, 110, 100);
  add.run('s', 'claude', 'proxy', 200, 100, 1000, null);
  const usage = readTurnUsage('s', turn, path);
  assert.deepEqual(usage, { turnRequests: 5, totals: { input: 50, output: 550 }, sessionCacheRate: 80, tps: 100 });
  assert.equal(readTurnUsage('other', turn, path), null);
  writeJsonAtomic(join(dir, 'turn-summary.json'), { ...turn, usage });
  writeJsonAtomic(join(dir, 'telemetry.json'), { conversationId: 's', turnStarted: turn.started });
  assert.equal(readTelemetry(dir).tps, 100);
  writeJsonAtomic(join(dir, 'telemetry.json'), { conversationId: 's', turnStarted: turn.started + 1 });
  assert.equal(readTelemetry(dir).tps, undefined);
  recordTurn({ ...submit, hook_event_name: 'Stop' }, file, path);
  assert.ok(readJsonSafe(file).stoppedAt);
  recordTurn(submit, file, path);
  assert.equal(readTurnUsage('s', readJsonSafe(file), path), null);
});
