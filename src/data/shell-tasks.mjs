import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { basename, dirname, isAbsolute } from 'node:path';
import { cleanInlineText, stripAnsi } from '../core/text.mjs';

export function shellText(value) {
  return stripAnsi(value)
    .replace(/(\b[\w-]*(?:pass(?:word)?|token|secret|api[_-]?key|authorization)\b\s*(?:[:=]\s*|\s+))(?:Bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s;]+)/gi, '$1***')
    .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]+/g, '***')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
}

export function indexShellTask(index, record) {
  if (!record || record.isSidechain || (record.sessionId && record.sessionId !== index.id)) return;
  const content = record.message?.content;
  const blocks = Array.isArray(content) ? content : [];
  if (record.type === 'assistant') {
    for (const block of blocks) {
      if (block?.type !== 'tool_use' || !['Bash', 'PowerShell'].includes(block.name)) continue;
      const command = shellText(block.input?.command).slice(0, 8192);
      index.commands.set(block.id, {
        command, name: cleanInlineText(shellText(block.input?.description || command), 120),
        started: Date.parse(record.timestamp),
      });
    }
    return;
  }
  const notice = record.attachment?.prompt ?? record.content ?? content;
  if (typeof notice === 'string' && notice.trimStart().startsWith('<task-notification>')) {
    const id = notice.match(/<task-id>([^<]+)<\/task-id>/)?.[1];
    if (id && /<status>(?:completed|failed|killed|stopped|cancelled)<\/status>/.test(notice)) index.shells.delete(id);
  }
  const result = record.toolUseResult;
  if (blocks.some(block => block?.type === 'tool_result' && !block.is_error) &&
      result?.task_id && result.task_type === 'local_bash' && result.message) {
    index.shells.delete(result.task_id);
  }
  for (const block of blocks) {
    if (block?.type !== 'tool_result') continue;
    const command = index.commands.get(block.tool_use_id);
    index.commands.delete(block.tool_use_id);
    const id = result?.backgroundTaskId;
    if (!command || typeof id !== 'string' || !/^[\w-]+$/.test(id)) continue;
    const path = result.backgroundOutputPath;
    const valid = typeof path === 'string' && isAbsolute(path) && basename(path) === `${id}.output` &&
      basename(dirname(path)) === 'tasks' && basename(dirname(dirname(path))) === index.id;
    index.shells.set(id, { ...command, id, output: valid ? path : null });
  }
}

// Only read the selected task's output tail. Never follow a task file symlink.
export function shellOutput(task) {
  if (!task.output) return '';
  let fd;
  try {
    fd = openSync(task.output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile()) return '';
    const buffer = Buffer.alloc(Math.min(16384, info.size));
    const n = readSync(fd, buffer, 0, buffer.length, info.size - buffer.length);
    return shellText(buffer.toString('utf8', 0, n)).trimEnd();
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function shellRows(state) {
  const count = state.shellCount;
  if (!count) return [];
  const tasks = [...(state.turnIndex?.shells?.values() || [])];
  if (tasks.length === count) return tasks;
  return [{ id: 'manager', name: state.language === 'en' ?
    `${count} shell${count === 1 ? '' : 's'}` : `${count} 个后台 Shell` }];
}
