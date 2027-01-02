import { projectHistory } from './session-review.mjs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { cleanInlineText } from '../core/text.mjs';
import { readJsonSafe } from '../core/paths.mjs';

export function usesRelay(env = process.env) {
  const config = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const settings = readJsonSafe(join(config, 'settings.json'), {});
  const base = env.ANTHROPIC_BASE_URL || settings?.env?.ANTHROPIC_BASE_URL;
  let origin;
  try { origin = new URL(base).origin; } catch {}
  const other = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
    .some(key => ['1', 'true'].includes(env[key] || settings?.env?.[key]));
  return other || Boolean(base && origin !== 'https://api.anthropic.com');
}

export function claudeQuotas(limits) {
  const quotas = [];
  for (const [window, id] of [['five_hour', 'claude-5h'], ['seven_day', 'claude-weekly']]) {
    const limit = limits?.[window];
    const used = limit?.used_percentage;
    if (!Number.isFinite(used) || used < 0 || used > 100) continue;
    const reset = limit.resets_at;
    quotas.push({
      id, remaining: 100 - used, disabled: false,
      resetTime: Number.isFinite(reset) && reset > 0 ? reset * 1000 : null,
    });
  }
  return quotas;
}

export function parseClaudeHistory(text, cwd) {
  const rows = [];
  const seen = new Set();
  for (const line of text.split('\n').reverse()) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const id = entry?.sessionId;
    if (typeof id !== 'string' || !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) continue;
    if (seen.has(id) || !entry.project || typeof entry.project !== 'string' || resolve(entry.project) !== cwd) continue;
    if (typeof entry.display !== 'string' || !entry.display.trim() || entry.display.startsWith('/')) continue;
    seen.add(id);
    rows.push({
      id, title: cleanInlineText(entry.display, 140), workspacePath: cwd,
      workspaceName: basename(cwd), modifiedAt: entry.timestamp,
    });
  }
  return rows;
}

export async function refreshClaudeHistory(state, env) {
  if (state.area5Tab !== state.historyTab) return;
  const cwd = state.projectDir;
  if (state.historyJob?.cwd === cwd) return;
  state.historyJob?.abort();
  const job = state.historyJob = new AbortController();
  job.cwd = cwd;
  state.historyLoading = true;
  try {
    const items = await projectHistory({ cwd, env, telemetry: state.telemetry, signal: job.signal });
    if (job.signal.aborted || state.projectDir !== cwd || state.area5Tab !== state.historyTab) return;
    const selected = state.history[state.cursor5]?.id;
    state.history = items;
    state.cursor5 = Math.max(0, items.findIndex(row => row.id === selected));
    state.historyError = false;
  } catch {
    if (!job.signal.aborted && state.projectDir === cwd) state.historyError = true;
  } finally {
    if (state.historyJob === job) {
      state.historyJob = null;
      state.historyLoading = false;
    }
  }
}
