import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative } from 'node:path';
import { cleanInlineText } from '../core/text.mjs';

const maxBytes = 8 * 1024 * 1024;
const maxEvents = 200;

function summary(value) {
  return cleanInlineText(value, 512)
    .replace(/\b(?:Bearer\s+|(?:api[_-]?key|token|password|secret)\s*[:=]\s*)\S+/gi, '***')
    .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]+/g, '***')
    .slice(0, 120);
}

function describe(input, cwd) {
  const path = input.file_path || input.notebook_path || input.path;
  if (typeof path === 'string') return summary(isAbsolute(path) && cwd ? relative(cwd, path) : path);
  // Avoid copying command arguments, file contents or tool output into the UI.
  const executable = typeof input.command === 'string' && input.command.trim().match(/^[\w./-]+(?=\s|$)/)?.[0];
  return summary(input.description || input.subject || input.pattern || executable);
}

function ingest(cache, record, cwd) {
  if (!record || record.isSidechain || record.isMeta || record.isCompactSummary) return;
  if (record.sessionId && record.sessionId !== cache.id) return;
  const content = record.message?.content;
  const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
  if (record.type === 'user') {
    const results = blocks.filter(b => b?.type === 'tool_result');
    for (const result of results) {
      const tool = cache.events.find(e => e.toolId && e.toolId === result.tool_use_id);
      if (tool) tool.status = result.is_error ? 'failed' : 'completed';
    }
    if (results.length) return;
    const text = summary(blocks.find(b => b?.type === 'text')?.text);
    if (text && !text.startsWith('<')) {
      cache.events.unshift({ number: ++cache.count, name: 'user', detail: text, status: 'completed' });
    }
  } else if (record.type === 'assistant') {
    for (const block of blocks) {
      if (block?.type !== 'tool_use' || !block.id || cache.events.some(e => e.toolId === block.id)) continue;
      cache.events.unshift({
        number: ++cache.count, toolId: block.id, name: cleanInlineText(block.name, 64),
        detail: describe(block.input || {}, cwd), status: 'pending',
      });
    }
  }
  if (cache.events.length > maxEvents) cache.events.length = maxEvents;
}

export function refreshTimeline(state) {
  const { conversationId: id, transcriptPath: file } = state.telemetry || {};
  if (state.timeline && (state.timeline.file !== file || state.timeline.id !== id)) {
    state.timeline = null;
    if (state.area5Tab === 3) state.cursor5 = 0;
  }
  if (state.area5Tab !== 3 || !id || typeof file !== 'string' || !isAbsolute(file) || basename(file) !== `${id}.jsonl`) return;
  let fd;
  try {
    const info = statSync(file);
    if (!info.isFile()) { state.timeline = null; return; }
    let cache = state.timeline;
    if (!cache || cache.ino !== info.ino || info.size < cache.size ||
        (info.size === cache.size && info.mtimeMs !== cache.mtime)) {
      cache = { file, id, ino: info.ino, count: 0, events: [], offset: 0 };
      state.timeline = cache;
    }
    if (cache.size === info.size) return;
    // On resume read only the tail. Keep incomplete lines for the next append.
    const start = Math.max(cache.offset, info.size - maxBytes);
    // Keep synchronous work bounded while the UI drains a resumed transcript.
    const buffer = Buffer.alloc(Math.min(info.size - start, 128 * 1024));
    fd = openSync(file, 'r');
    const bytes = readSync(fd, buffer, 0, buffer.length, start);
    if (start > cache.offset) {
      cache.partial = null;
      cache.skip = true;
    }
    const data = cache.partial?.length ? Buffer.concat([cache.partial, buffer.subarray(0, bytes)]) : buffer.subarray(0, bytes);
    let pos = 0;
    while (pos < data.length) {
      const end = data.indexOf(10, pos);
      if (end < 0) break;
      if (!cache.skip) {
        let row;
        try { row = JSON.parse(data.toString('utf8', pos, end)); } catch {}
        ingest(cache, row, state.projectDir);
      }
      cache.skip = false;
      pos = end + 1;
    }
    if (data.length - pos > maxBytes) cache.skip = true;
    cache.partial = cache.skip ? null : Buffer.from(data.subarray(pos));
    cache.offset = start + bytes;
    cache.loading = cache.offset < info.size;
    cache.size = start + bytes;
    cache.mtime = info.mtimeMs;
  } catch {
    state.timeline = null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
