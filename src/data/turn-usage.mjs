import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../core/paths.mjs';

const database = join(homedir(), '.cc-switch', 'cc-switch.db');

function query(path, sql) {
  if (!existsSync(path)) return null;
  try {
    const Database = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
    if (!Database) {
      const result = execFileSync('sqlite3', ['-readonly', '-json', path, sql], {
        timeout: 800, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
      });
      return JSON.parse(result)[0];
    }
    const db = new Database(path, { readOnly: true });
    try {
      return db.prepare(sql).get();
    } finally {
      db.close();
    }
  } catch {
    // Missing, busy or incompatible CC Switch databases leave native telemetry intact.
    return null;
  }
}

// CC Switch timestamps have second precision. The row boundary also excludes
// requests from an earlier prompt that completed in the very same second.
export function recordTurn(event, file, path = database) {
  const id = event.session_id;
  if (!file || event.agent_id || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id || '')) return;
  if (event.hook_event_name === 'UserPromptSubmit') {
    const started = Date.now();
    const row = query(path, 'SELECT MAX(rowid) AS last FROM proxy_request_logs');
    writeJsonAtomic(file, { id, started, after: row?.last || 0 });
  } else if (event.hook_event_name === 'Stop') {
    const turn = readJsonSafe(file);
    if (turn?.id === id) writeJsonAtomic(file, { ...turn, stoppedAt: Date.now() });
  }
}

// CC Switch 4.0.60: Claude input excludes cache. Only eligible streaming
// samples contribute to aggregate speed, weighted by generation duration.
export function readTurnUsage(id, turn, path = database) {
  if (typeof id !== 'string' || id !== turn?.id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return null;
  if (!Number.isSafeInteger(turn.started) || !Number.isSafeInteger(turn.after)) return null;
  const row = query(path, `
    WITH requests AS (
      SELECT input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
             latency_ms - first_token_ms AS ms, first_token_ms
      FROM proxy_request_logs
      WHERE session_id = '${id}' AND app_type = 'claude' AND data_source = 'proxy'
        AND status_code BETWEEN 200 AND 299
        AND created_at >= ${Math.floor(turn.started / 1000)} AND rowid > ${turn.after}
    ), samples AS (
      SELECT *, output_tokens >= 100 AND first_token_ms >= 0 AND ms >= 100
        AND output_tokens * 1000 <= 10000 * ms AS eligible FROM requests
    )
    SELECT COUNT(*) AS requests, SUM(input_tokens) AS fresh, SUM(output_tokens) AS output,
           SUM(cache_read_tokens) AS cached, SUM(cache_creation_tokens) AS written,
           SUM(CASE WHEN eligible THEN output_tokens END) AS speed_tokens,
           SUM(CASE WHEN eligible THEN ms END) AS speed_ms
    FROM samples`);
  if (!row?.requests) return null;
  const total = row.fresh + row.cached + row.written;
  return {
    turnRequests: row.requests,
    totals: { input: row.fresh, output: row.output },
    sessionCacheRate: total ? row.cached * 100 / total : null,
    tps: row.speed_ms ? row.speed_tokens * 1000 / row.speed_ms : null,
  };
}
