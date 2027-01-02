import { indexShellTask } from './shell-tasks.mjs';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { cleanInlineText, stripAnsi, clusters, cellWidth } from '../core/text.mjs';

export function userPrompt(text, blocks) {
  if (/^\s*<(?:local-command|command-name|task-notification|system-reminder|teammate-message|user-prompt-submit-hook|bash-stdout|bash-stderr)\b/i.test(text)) return;
  return cleanInlineText(text.replace(/\s+/g, ' '), 8192) ||
    (blocks.some(block => block?.type === 'image') ? '[Image]' : '');
}

function addMessage(index, record) {
  if (!record || !['user', 'assistant'].includes(record.type) || record.isSidechain || record.isMeta || record.isCompactSummary) return;
  if (record.sessionId && record.sessionId !== index.id) return;
  const content = record.message?.content;
  const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
  if (blocks.some(block => block?.type === 'tool_result')) return;
  const text = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n');
  if (record.type === 'user') {
    const prompt = userPrompt(text, blocks);
    const key = record.promptId || record.uuid;
    if (!prompt || (key && index.seen.has(key))) return;
    if (key) index.seen.add(key);
    index.turns.push({ key: key || 'row-' + index.turns.length, prompt, reply: '' });
  } else if (record.type === 'assistant' && text) {
    const turn = index.turns.at(-1);
    if (turn && turn.reply.length < 4096) {
      turn.reply = cleanInlineText(turn.reply + ' ' + text.replace(/\s+/g, ' '), 4096);
    }
  }
}

// Read each complete line once. Resume can include prompts older than the tmux buffer.
export async function refreshTurns(state) {
  const { conversationId: id, transcriptPath: file } = state.telemetry || {};
  if (state.turnIndex && (state.turnIndex.id !== id || state.turnIndex.file !== file)) {
    state.turnIndex = null;
    state.scrollback = null;
  }
  if (!id || typeof file !== 'string' || !isAbsolute(file) || basename(file) !== `${id}.jsonl`) return;
  const index = state.turnIndex ||= { id, file, turns: [], seen: new Set(), offset: 0 };
  if (index.loading) return index.loading;
  index.loading = readChanges(state, index).catch(() => {
    // The first status line may arrive before Claude creates its transcript.
  }).finally(() => { index.loading = null; });
  return index.loading;
}

async function readChanges(state, index) {
  const info = await stat(index.file);
  if (state.turnIndex !== index || !info.isFile()) return;
  if (index.ino !== info.ino || info.size < index.size ||
      (info.size === index.size && info.mtimeMs !== index.mtime)) {
    index.offset = 0;
    index.turns = [];
    index.seen.clear();
    index.shells = new Map();
    index.commands = new Map();
    index.ino = info.ino;
    index.size = 0;
  }
  if (index.size === info.size) return;
  const stream = createReadStream(index.file, { start: index.offset, end: info.size - 1, encoding: 'utf8' });
  let partial = '';
  for await (const chunk of stream) {
    if (state.turnIndex !== index) return;
    const lines = (partial + chunk).split('\n');
    partial = lines.pop();
    for (const line of lines) {
      index.offset += Buffer.byteLength(line) + 1;
      if (!line.includes('"user"') && !line.includes('"assistant"') && !line.includes('<task-notification>')) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      indexShellTask(index, record);
      addMessage(index, record);
    }
  }
  index.size = info.size;
  index.mtime = info.mtimeMs;
}

export function promptRows(lines) {
  const rows = [];
  for (const [row, line] of lines.entries()) {
    const match = stripAnsi(line).match(/^\s*❯\s+(.+?)\s*$/);
    if (match && !match[1].startsWith('/')) rows.push({ row, text: match[1].trim() });
  }
  return rows;
}

// Match from the end so repeated prompts map to the most recent visible occurrence.
export function turnTargets(lines, turns) {
  const rows = promptRows(lines);
  if (!turns?.length) return rows.map(({ row }) => ({ row }));
  let next = rows.length - 1;
  const targets = turns.map(turn => ({ ...turn }));
  for (let i = targets.length - 1; i >= 0 && next >= 0; i--) {
    const prompt = targets[i].prompt;
    for (let j = next; j >= 0; j--) {
      const text = rows[j].text;
      if (prompt.startsWith(text) || text.startsWith(prompt)) {
        targets[i].row = rows[j].row;
        next = j - 1;
        break;
      }
    }
  }
  return targets;
}

export function turnPreview(turn, width) {
  const rows = [];
  for (const text of ['❯ ' + turn.prompt, turn.reply && '● ' + turn.reply]) {
    if (!text) continue;
    let line = '';
    let used = 0;
    for (const char of clusters(text)) {
      const size = cellWidth(char);
      if (used + size > width) {
        rows.push(line);
        line = '';
        used = 0;
      }
      line += char;
      used += size;
    }
    rows.push(line);
  }
  return rows;
}
