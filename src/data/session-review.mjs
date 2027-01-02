import { createReadStream } from 'node:fs';
import { open, mkdir, readdir, readFile, link, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve, basename, dirname, isAbsolute } from 'node:path';
import { getConfigDir } from '../core/paths.mjs';
import { cleanInlineText } from '../core/text.mjs';
import { shellText } from './shell-tasks.mjs';
import { usageIds, usageLedger, sumUsage } from './project-usage.mjs';
import { userPrompt } from './chat-turns.mjs';

const safeId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const claudeDir = env => env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

async function* records(file, signal) {
  const input = createReadStream(file, { encoding: 'utf8', signal });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      signal?.throwIfAborted();
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      if (record && typeof record === 'object') yield record;
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

function projectDir(context) {
  const { transcriptPath, conversationId } = context.telemetry || {};
  if (safeId(conversationId) && typeof transcriptPath === 'string' && isAbsolute(transcriptPath)
      && basename(transcriptPath) === conversationId + '.jsonl') return dirname(transcriptPath);
  return join(claudeDir(context.env), 'projects', context.cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

async function entries(dir) {
  try { return await readdir(dir, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export function historyOrder(a, b) {
  return Number(b.favorite) - Number(a.favorite) || (b.modifiedAt || 0) - (a.modifiedAt || 0) || a.id.localeCompare(b.id);
}

export async function projectHistory(context) {
  const sessions = new Map();
  try {
    for await (const row of records(join(claudeDir(context.env), 'history.jsonl'), context.signal)) {
      if (!safeId(row.sessionId) || typeof row.project !== 'string' || resolve(row.project) !== context.cwd) continue;
      const title = cleanInlineText(row.display, 160);
      if (!title || title.startsWith('/')) continue;
      const item = sessions.get(row.sessionId) || { id: row.sessionId, prompts: [] };
      item.title = title;
      item.modifiedAt = row.timestamp;
      item.prompts.push(title);
      sessions.set(item.id, item);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const favorites = join(getConfigDir(context.env), 'favorites');
  for (const file of await entries(favorites)) {
    const id = basename(file.name, '.txt');
    if (!file.isFile() || !file.name.endsWith('.txt') || !safeId(id)) continue;
    context.signal?.throwIfAborted();
    if (await readFile(join(favorites, file.name), 'utf8').catch(() => '') !== context.cwd) continue;
    const item = sessions.get(id) || { id, title: id, prompts: [] };
    item.favorite = true;
    sessions.set(id, item);
  }
  for (const file of await entries(projectDir(context))) {
    context.signal?.throwIfAborted();
    const id = basename(file.name, '.jsonl');
    if (id === 'history' || !file.isFile() || !file.name.endsWith('.jsonl') || !safeId(id)) continue;
    const item = sessions.get(id) || { id, title: id, prompts: [] };
    // Encoded Claude project paths can collide. Check otherwise unknown files.
    if (!item.prompts.length && id !== context.telemetry?.conversationId) {
      let eligible = false;
      try {
        for await (const row of records(join(projectDir(context), file.name), context.signal)) {
          if (row.sessionId && row.sessionId !== id) break;
          if (row.cwd && (typeof row.cwd !== 'string' || resolve(row.cwd) !== context.cwd)) break;
          eligible = true;
          if (row.type === 'user' && typeof row.message?.content === 'string') {
            item.title = cleanInlineText(row.message.content, 160) || id;
            item.modifiedAt = Date.parse(row.timestamp) || 0;
            break;
          }
          if (row.cwd || row.type === 'assistant') break;
        }
      } catch { context.signal?.throwIfAborted(); }
      if (!eligible) continue;
    }
    item.available = true;
    sessions.set(id, item);
  }
  for (const item of sessions.values()) {
    item.workspaceName = basename(context.cwd);
    item.workspacePath = context.cwd;
    item.favorite = Boolean(item.favorite);
  }
  return [...sessions.values()].sort(historyOrder);
}

export async function searchSessions(context, items, query, progress) {
  const needle = query.trim().toLowerCase();
  const matches = [];
  let scanned = 0;
  for (const item of items) {
    if (++scanned % 100 === 0) await new Promise(resolve => setImmediate(resolve));
    context.signal?.throwIfAborted();
    let match = [item.title, item.id, item.workspacePath, ...item.prompts].some(value => value.toLowerCase().includes(needle));
    if (!match && item.available) {
      try {
        for await (const row of records(join(projectDir(context), item.id + '.jsonl'), context.signal)) {
          if (!belongs(row, context, item.id) || !['user', 'assistant'].includes(row.type)) continue;
          const content = row.message?.content;
          const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
          if (blocks.some(b => b?.type === 'text' && typeof b.text === 'string' && b.text.toLowerCase().includes(needle))) {
            match = true;
            break;
          }
        }
      } catch { context.signal?.throwIfAborted(); }
    }
    if (match) matches.push(item);
    if (match && matches.length % 20 === 0) progress?.(matches.slice());
  }
  return matches;
}

export async function toggleFavorite(item, env) {
  if (!safeId(item.id)) throw new Error('Invalid session');
  const dir = join(getConfigDir(env), 'favorites');
  const path = join(dir, item.id + '.txt');
  if (item.favorite) await rm(path, { force: true });
  else {
    await mkdir(dir, { recursive: true });
    await writeFile(path, item.workspacePath, { flag: 'wx', mode: 0o600 });
  }
  item.favorite = !item.favorite;
}

function changeFor(tool, result) {
  const input = tool.input || {};
  const path = cleanInlineText(input.file_path || input.notebook_path, 1024);
  if (!path) return null;
  const action = result?.type === 'create' ? 'add' : result?.type === 'delete' ? 'delete' : 'edit';
  const meta = { path, action, tool: tool.name, diff: [] };
  if (result?.isBinary || /\.(png|jpe?g|gif|pdf|zip|exe|bin|woff2?)$/i.test(path)) return { ...meta, reason: 'binary' };
  if (result?.modifiedExternally || result?.concurrent) return { ...meta, reason: 'external' };
  if (Buffer.byteLength(JSON.stringify([input, result?.structuredPatch])) > 65536) return { ...meta, reason: 'large' };
  const lines = [];
  if (Array.isArray(result?.structuredPatch)) {
    for (const hunk of result.structuredPatch) {
      if (!Array.isArray(hunk?.lines)) continue;
      lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines);
    }
  }
  if (!lines.length) {
    const edits = Array.isArray(input.edits) ? input.edits : [input];
    for (const edit of edits) {
      if (typeof edit?.old_string !== 'string' || typeof edit.new_string !== 'string') continue;
      if (edit.old_string) lines.push(...edit.old_string.split('\n').map(line => '-' + line));
      if (edit.new_string) lines.push(...edit.new_string.split('\n').map(line => '+' + line));
    }
    if (tool.name === 'Write' && result?.type === 'create' && typeof input.content === 'string') {
      for (const line of input.content.split('\n')) lines.push('+' + line);
    }
  }
  if (lines.some(line => String(line).includes('\0'))) return { ...meta, reason: 'binary' };
  const diff = lines.map(line => shellText(String(line)));
  if (Buffer.byteLength(JSON.stringify(diff)) > 65536) return { ...meta, reason: 'large' };
  return { ...meta, diff };
}

function belongs(row, context, id) {
  return !row.isSidechain && !row.isMeta && !row.isCompactSummary &&
    (!row.sessionId || row.sessionId === id) &&
    (!row.cwd || (typeof row.cwd === 'string' && resolve(row.cwd) === context.cwd));
}

export async function projectUsage(context) {
  const sessions = [];
  let skipped = 0;
  const counted = new Set();
  for (const item of await projectHistory(context)) {
    if (!item.available) { skipped++; continue; }
    const ledger = usageLedger();
    let found = false;
    let overlaps = false;
    const ids = new Set();
    try {
      for await (const row of records(join(projectDir(context), item.id + '.jsonl'), context.signal)) {
        if (!belongs(row, context, item.id)) continue;
        found = true;
        if (row.type === 'assistant') {
          const keys = usageIds(row);
          if (keys.some(key => counted.has(key))) {
            overlaps = true;
            continue;
          }
          for (const key of keys) ids.add(key);
        }
        ledger.record(row);
      }
      if (!found) { skipped++; continue; }
      // A fork can repeat the parent transcript. Its cumulative total cannot
      // be split between shared and new requests without per-message data.
      if (!overlaps) {
        const snapshot = await readSnapshot(context, item.id);
        if (snapshot) ledger.record(snapshot);
      }
      for (const key of ids) counted.add(key);
      sessions.push(ledger.summary({ ignoreSnapshots: overlaps }));
    } catch {
      context.signal?.throwIfAborted();
      skipped++;
    }
  }
  return { ...sumUsage(sessions), skipped };
}

export async function readSession(context, id) {
  if (!safeId(id)) throw new Error('Invalid session');
  const turns = [];
  const seen = new Set();
  const pending = new Map();
  const tools = new Set();
  const changes = await readChangeIndex(context, id);
  let diffBytes = 0;
  let textBytes = 0;
  for await (const row of records(join(projectDir(context), id + '.jsonl'), context.signal)) {
    if (!belongs(row, context, id)) continue;
    if (row.type === 'assistant' && row.uuid) {
      if (seen.has('assistant:' + row.uuid)) continue;
      seen.add('assistant:' + row.uuid);
    }
    const timestamp = typeof row.timestamp === 'number' ? row.timestamp : Date.parse(row.timestamp);
    const current = turns.at(-1);
    if (current && row.type === 'system' && row.subtype === 'turn_duration') {
      current.ended = timestamp;
      current.duration = row.durationMs;
      current.status ||= 'done';
    }
    const content = row.message?.content;
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
    const text = blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
    if (row.type === 'user') {
      const results = blocks.filter(b => b?.type === 'tool_result');
      for (const result of results) {
        const call = pending.get(result.tool_use_id);
        pending.delete(result.tool_use_id);
        if (!call || result.is_error) continue;
        const change = changeFor(call.tool, results.length === 1 ? row.toolUseResult : null);
        if (!change) continue;
        change.toolId = result.tool_use_id;
        change.path = resolve(context.cwd, change.path);
        const bytes = Buffer.byteLength(JSON.stringify(change.diff));
        if (change.diff.length && diffBytes + bytes > 1024 * 1024) {
          change.reason = 'limit';
          change.diff = [];
        } else if (change.diff.length) diffBytes += bytes;
        call.turn.changes.push(change);
      }
      if (results.length) continue;
      const prompt = userPrompt(text, blocks);
      const key = row.promptId || row.uuid;
      if (!prompt || (key && seen.has(key))) continue;
      if (key) seen.add(key);
      turns.push({ key: key || 'row-' + turns.length, number: turns.length + 1, session: id,
        started: timestamp, prompt: shellText(text || prompt), replies: [], changes: [], tools: 0, ledger: usageLedger() });
      textBytes += Buffer.byteLength(text);
    } else if (row.type === 'assistant' && turns.length) {
      const turn = turns.at(-1);
      turn.ledger.record(row);
      if (row.message?.stop_reason === 'end_turn' || row.message?.stop_reason === 'stop_sequence' || row.isApiErrorMessage) {
        turn.status = row.isApiErrorMessage ? 'error' : 'done';
        turn.ended = timestamp;
      }
      if (text) {
        turn.replies.push(shellText(text));
        textBytes += Buffer.byteLength(text);
      }
      for (const tool of blocks) {
        if (tool?.type !== 'tool_use' || !tool.id || tools.has(tool.id)) continue;
        tools.add(tool.id);
        turn.tools++;
        for (const file of changes.get(tool.id) || []) {
          turn.changes.push({ ...file, tool: tool.name, toolId: tool.id, diff: [], reason: 'external' });
        }
        if (!['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool.name)) continue;
        pending.set(tool.id, { turn, tool });
      }
    }
    if (textBytes > 16 * 1024 * 1024) {
      throw Object.assign(new Error('Session exceeds 16 MiB'), { code: 'EFBIG' });
    }
  }
  for (const turn of turns) {
    if (turn.number % 100 === 0) {
      await new Promise(resolve => setImmediate(resolve));
      context.signal?.throwIfAborted();
    }
    const files = new Map();
    for (const change of turn.changes) {
      const prior = files.get(change.path);
      if (!prior) {
        files.set(change.path, change);
        continue;
      }
      if (prior.action !== 'add' || change.action !== 'edit') prior.action = change.action;
      prior.toolId = change.toolId;
      prior.reason ||= change.reason;
      if (prior.diff.length + change.diff.length > 65536) prior.reason = 'large';
      if (!prior.reason) {
        prior.diff.push(...change.diff);
        if (Buffer.byteLength(JSON.stringify(prior.diff)) > 65536) prior.reason = 'large';
      }
      if (prior.reason) prior.diff = [];
    }
    turn.changes = [...files.values()];
    turn.usage = turn.ledger.summary();
    delete turn.ledger;
    if (Number.isFinite(turn.ended) && Number.isFinite(turn.started) && turn.ended >= turn.started) {
      turn.duration ??= turn.ended - turn.started;
    }
  }
  return turns;
}

async function readSnapshot(context, id) {
  try {
    const file = join(getConfigDir(context.env), 'usage', id + '.json');
    const snapshot = JSON.parse(await readFile(file, 'utf8'));
    if (snapshot.cwd === context.cwd) return snapshot;
  } catch { /* Older sessions may have no status line. */ }
}

async function readChangeIndex(context, id) {
  const map = new Map();
  try {
    for await (const row of records(join(getConfigDir(context.env), 'changes', id + '.jsonl'), context.signal)) {
      if (row.cwd === context.cwd && row.toolId && Array.isArray(row.files)) {
        map.set(row.toolId, row.files.filter(file => typeof file?.path === 'string' && ['add', 'edit', 'delete'].includes(file.action)));
      }
    }
  } catch { context.signal?.throwIfAborted(); }
  return map;
}

export function exportPath(context, id) {
  if (!safeId(id)) throw new Error('Invalid session');
  return join(getConfigDir(context.env), 'exports', id + '-' + randomUUID().slice(0, 8) + '.md');
}

// Only offer this session's explicitly exported patches for removal.
export async function diffExports(context, id) {
  if (!safeId(id)) return [];
  const dir = join(getConfigDir(context.env), 'exports');
  return (await entries(dir)).filter(entry => entry.isFile() && entry.name.startsWith(id + '-') &&
    /^[a-f0-9]{8}\.diff\.md$/.test(entry.name.slice(id.length + 1)))
    .map(entry => ({ title: entry.name, path: join(dir, entry.name) }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

export async function removeDiffExport(context, id, path) {
  const files = await diffExports(context, id);
  context.signal?.throwIfAborted();
  if (!files.some(item => item.path === path)) throw new Error('Unknown export');
  await rm(path);
}

function redact(value) {
  return shellText(value)
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .replace(/["']?\b(?:env|environment|hook_input|hook_payload)["']?\s*:\s*\{[^}]*\}/gi, '***')
    .replace(/\b[A-Z_][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;]+)/g, '***')
    .replace(/(^|\n)([+-]?\s*(?:export\s+)?[A-Z_][A-Z0-9_]*=)[^\n]*/g, '$1$2***')
    .replace(/(\b[\w-]*(?:token|pass(?:word)?|secret|api[_-]?key|authorization)["']?\s*[:=]\s*)[^\n]*/gi, '$1***')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '***')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1***@');
}

export async function exportMarkdown(file, turns, { en, body, diff, signal }) {
  if (!turns.length) throw new Error('No transcript');
  await mkdir(dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile('# Claude Code\n');
      for (const turn of turns) {
        signal?.throwIfAborted();
        const text = ['## ' + (en ? 'Turn ' + turn.number : '第 ' + turn.number + ' 轮')];
        const unknown = en ? 'Not recorded' : '未记录';
        text.push(`In ${turn.usage.input ?? unknown} · Out ${turn.usage.output ?? unknown} · USD ${turn.usage.usd ?? unknown}`);
        if (body) {
          text.push(en ? '### User' : '### 用户', redact(turn.prompt), '### Claude');
          for (const reply of turn.replies) text.push(redact(reply));
        }
        if (turn.changes.length) text.push(en ? '### Changes' : '### 改动');
        for (const change of turn.changes) {
          text.push('- ' + change.action + ' ' + redact(change.path));
          if (diff && change.diff.length) text.push('~~~diff\n' + redact(change.diff.join('\n')) + '\n~~~');
        }
        await handle.writeFile('\n' + text.join('\n\n') + '\n');
      }
    } finally { await handle.close(); }
    signal?.throwIfAborted();
    await link(tmp, file);
  } finally { await rm(tmp, { force: true }); }
}
