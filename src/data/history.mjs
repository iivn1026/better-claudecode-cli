import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getRuntimeBaseDir, readJsonSafe } from '../core/paths.mjs';

// Runtime files outlive their processes. Only consider a live runner and a
// conversation reported since that particular native child was launched.
export function conversationOwner(id, env = process.env) {
  if (!id) return null;
  const base = getRuntimeBaseDir(env);
  let dirs;
  try {
    dirs = readdirSync(base, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const path = join(base, dir.name);
    const runner = readJsonSafe(join(path, 'runner-state.json'), null);
    if (!runner?.running || runner.ended || !Number.isInteger(runner.pid) || runner.pid <= 0) continue;
    const telemetry = readJsonSafe(join(path, 'telemetry.json'), null);
    if (telemetry?.conversationId !== id || !(telemetry.updatedAt >= runner.updatedAt)) continue;
    try {
      process.kill(runner.pid, 0);
      return dir.name;
    } catch {
      // A closed window may have left a stale runner-state.json.
    }
  }
  return null;
}


export function relativeTimeShort(isoOrDate) {
  const t = typeof isoOrDate === 'number' ? isoOrDate : Date.parse(String(isoOrDate || '').replace(' ', 'T'));
  if (!Number.isFinite(t)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}
