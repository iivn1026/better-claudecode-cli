import { getConfigDir, ensureDir } from '../core/paths.mjs';
import { toolFiles, isArtifact } from './turn-files.mjs';
import { openSync, closeSync, readSync, fstatSync, appendFileSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cleanInlineText } from '../core/text.mjs';

const label = value => cleanInlineText(value, 120);
const idOf = value => label(String(value ?? ''));
const statuses = new Set(['pending', 'in_progress', 'completed', 'deleted']);

export function activityHooks(command) {
  const handler = { type: 'command', command, timeout: 3 };
  const hooks = {};
  for (const event of ['SessionStart', 'UserPromptSubmit', 'SubagentStart', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'Stop', 'StopFailure']) {
    hooks[event] = [{ hooks: [handler] }];
  }
  hooks.PreToolUse = [{ matcher: '^(Bash|PowerShell)$', hooks: [handler] }];
  hooks.PostToolUseFailure = hooks.PreToolUse;
  hooks.PostToolUse = [{ matcher: '^(TaskUpdate|TodoWrite|Workflow|Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)$', hooks: [handler] }];
  return hooks;
}

// Only persist short display fields, never the full hook payload.
function activityEvent(event) {
  const input = event.tool_input || {};
  const kind = event.hook_event_name;
  const id = idOf(event.agent_id);
  switch (kind) {
    case 'UserPromptSubmit':
      return id ? null : { type: 'turn' };
    case 'SessionStart':
      return ['clear', 'startup'].includes(event.source) ? { type: 'reset' } : null;
    case 'SubagentStart':
    case 'SubagentStop':
      return id ? { type: 'agent', id, name: label(event.agent_description || event.agent_type),
        status: kind === 'SubagentStart' ? 'running' : 'ended' } : null;
    case 'TaskCreated':
    case 'TaskCompleted':
      return { type: 'step', id: idOf(event.task_id), name: label(event.task_subject),
        status: kind === 'TaskCreated' ? 'pending' : 'completed' };
    case 'PostToolUse':
      if (event.tool_name === 'TaskUpdate') {
        return { type: 'step', id: idOf(input.taskId), name: label(input.subject),
          status: statuses.has(input.status) ? input.status : undefined };
      }
      if (event.tool_name === 'TodoWrite' && Array.isArray(input.todos)) {
        return { type: 'todos', items: input.todos.slice(0, 200).map(item => ({
          name: label(item.content), status: statuses.has(item.status) ? item.status : 'pending',
        })) };
      }
      if (event.tool_name === 'Workflow') {
        const response = event.tool_response || {};
        const dir = typeof response.transcriptDir === 'string' ? response.transcriptDir : '';
        const runId = idOf(response.runId || basename(dir));
        const fromJournal = basename(dir) === runId && basename(dirname(dir)) === 'workflows'
          && basename(dirname(dirname(dir))) === 'subagents';
        const sessionDir = fromJournal ? dirname(dirname(dirname(dir))) : event.transcript_path?.replace(/\.jsonl$/, '');
        return { type: 'workflow', id: idOf(response.taskId || event.tool_use_id), runId, sessionDir,
          name: label(response.workflowName || input.name || input.description) || 'Workflow', status: 'submitted' };
      }
      break;
    case 'StopFailure':
      return id ? null : { type: 'error' };
    case 'Stop':
      if (id) return null;
      if (!Array.isArray(event.background_tasks)) return { type: 'done' };
      return { type: 'background', tasks: event.background_tasks
        .filter(task => ['subagent', 'workflow'].includes(task.type))
        .map(task => ({ type: task.type, id: idOf(task.id), name: label(task.name || task.agent_type) })) };
  }
  return null;
}

export function recordActivity(event, file) {
  const files = toolFiles(event, file);
  if (typeof event.tool_use_id === 'string') {
    for (const file of files) file.toolId = idOf(event.tool_use_id);
  }
  const row = files.length ? { type: 'files', files } : activityEvent(event);
  if (files.length && /^(Bash|PowerShell)$/.test(event.tool_name) && event.cwd &&
      typeof event.session_id === 'string' && /^[\w-]{1,128}$/.test(event.session_id)) {
    const dir = join(getConfigDir(), 'changes');
    const index = join(dir, event.session_id + '.jsonl');
    const data = JSON.stringify({ toolId: event.tool_use_id, cwd: event.cwd, files }) + '\n';
    try {
      ensureDir(dir);
      if ((statSync(index, { throwIfNoEntry: false })?.size || 0) + Buffer.byteLength(data) <= 1024 * 1024) {
        appendFileSync(index, data, { mode: 0o600 });
      }
    } catch { /* Optional indexing must not block activity updates. */ }
  }
  if (row && ['agent', 'workflow', 'background'].includes(row.type)) {
    row.at = Date.now();
    if (event.parent_agent_id) row.parentId = idOf(event.parent_agent_id);
  }
  if (row) appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
}

function activityReducer() {
  let turns = 0;
  let turnStatus = 'idle';
  const agents = new Map();
  const steps = new Map();
  const changes = new Map();
  const artifacts = new Set();
  let todos = [];
  function append(text) {
    for (const line of text.split('\n')) {
      if (!line) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row !== 'object') continue;
      if (row.type === 'reset') {
        turns = 0;
        turnStatus = 'idle';
        agents.clear();
        steps.clear();
        changes.clear();
        artifacts.clear();
        todos = [];
      } else if (row.type === 'turn') {
        turns++;
        turnStatus = 'working';
        changes.clear();
      } else if (row.type === 'files' && Array.isArray(row.files)) {
        for (const file of row.files) {
          if (typeof file?.path !== 'string') continue;
          const created = changes.get(file.path)?.action === 'add';
          changes.set(file.path, created && file.action === 'edit' ? changes.get(file.path) : file);
          if (file.action === 'delete') artifacts.delete(file.path);
          else if (isArtifact(file.path)) artifacts.add(file.path);
        }
      } else if (row.type === 'done' || row.type === 'error') {
        turnStatus = row.type;
      } else if (row.type === 'background' && Array.isArray(row.tasks)) {
        turnStatus = 'done';
        row.tasks = row.tasks.filter(task => typeof task?.id === 'string' && task.id);
        const live = new Set(row.tasks.map(task => task.id));
        for (const agent of agents.values()) {
          if (agent.name === 'workflow-subagent' && row.tasks.some(task => task.type === 'workflow')) continue;
          if (['running', 'background', 'submitted'].includes(agent.status) && !live.has(agent.id)) {
            agent.status = 'ended';
            agent.ended = row.at;
          }
        }
        for (const task of row.tasks) {
          if (task.type === 'subagent' && agents.get(task.id)?.status === 'ended') continue;
          agents.set(task.id, { ...agents.get(task.id), ...task, status: task.type === 'workflow' ? 'background' : 'running' });
        }
      } else if (row.type === 'todos') {
        todos = Array.isArray(row.items) ? row.items.filter(Boolean) : [];
      } else if (typeof row.id === 'string' && row.id) {
        const list = row.type === 'step' ? steps : agents;
        if (row.status === 'deleted') {
          list.delete(row.id);
          continue;
        }
        const old = list.get(row.id);
        if (list === agents && row.status === 'running' && old?.status === 'ended') {
          row.started = row.at;
          row.status = 'ended';
        }
        if (list === agents) {
          if (row.status === 'ended') {
            row.ended = old?.ended ?? row.at;
            if (old?.name && row.name === 'workflow-subagent') row.name = old.name;
          } else if (!old || old.status === 'ended') row.started = row.at;
        }
        list.set(row.id, { ...old, ...row, name: row.name || old?.name || row.id,
          status: row.status || old?.status || 'pending' });
      }
    }
  }
  function snapshot() {
    return {
      turns, turnStatus, agents: [...agents.values()].reverse(), steps: [...steps.values(), ...todos],
      changes: [...changes.values()], artifacts: [...artifacts],
    };
  }
  return { append, snapshot };
}

export function parseActivity(text) {
  const reducer = activityReducer();
  reducer.append(text);
  return reducer.snapshot();
}

// Keep byte offsets, including when a UTF-8 character straddles two appends.
// Check the previous tail as a truncate-and-regrow can look like an append.
function readActivity(path, previous) {
  const fd = openSync(path, 'r');
  try {
    const { dev, ino, size, mtimeMs, ctimeMs } = fstatSync(fd);
    let old = previous;
    if (old && (old.dev !== dev || old.ino !== ino || size < old.size)) old = null;
    function read(start, length) {
      const bytes = Buffer.alloc(length);
      if (readSync(fd, bytes, 0, length, start) !== length) throw new Error('Activity changed during read');
      return bytes;
    }
    // Windows may assign identical timestamps to two equal-length writes.
    const verificationBytes = old?.tail.length || 0;
    if (old && !old.tail.equals(read(old.size - verificationBytes, verificationBytes))) old = null;
    if (old && old.size === size) {
      if (old.mtimeMs === mtimeMs && old.ctimeMs === ctimeMs && !old.loading) {
        old.bytesRead = 0;
        old.verificationBytes = verificationBytes;
        return old;
      }
      old = null;
    }
    // Bound work per UI tick. A short suffix identifies an in-place rewrite.
    const position = old?.size || 0;
    const bytesRead = Math.min(size - position, 128 * 1024);
    const chunk = read(position, bytesRead);
    const endPosition = position + bytesRead;
    const tail = Buffer.concat([old?.tail || Buffer.alloc(0), chunk.subarray(-128)]).subarray(-128);
    const offset = old?.offset || 0;
    const bytes = old?.partial?.length ? Buffer.concat([old.partial, chunk]) : chunk;
    const end = bytes.lastIndexOf(10) + 1;
    const reducer = old?.reducer || activityReducer();
    reducer.append(bytes.toString('utf8', 0, end));
    const loading = endPosition < size;
    return { dev, ino, size: endPosition, mtimeMs, ctimeMs, tail, reducer, offset: offset + end,
      bytesRead, verificationBytes, loading, partial: Buffer.from(bytes.subarray(end)),
      base: loading ? old?.base || parseActivity('') : reducer.snapshot(), cache: old?.cache || new Map() };
  } finally {
    closeSync(fd);
  }
}

// The workflow journal is updated during a run. Its final summary can arrive
// after the last hook, so check both even when the hook log is unchanged.
function workflowData(workflow, cache) {
  const { sessionDir, runId } = workflow;
  if (!sessionDir || !/^wf_[\w-]+$/.test(runId)) return null;
  const journal = join(sessionDir, 'subagents', 'workflows', runId, 'journal.jsonl');
  const summary = join(sessionDir, 'workflows', runId + '.json');
  const info = statSync(journal, { throwIfNoEntry: false });
  const size = info?.size || 0;
  const stamp = statSync(summary, { throwIfNoEntry: false })?.mtimeMs;
  const previous = cache.get(runId);
  if (previous && previous.size === size && previous.mtime === info?.mtimeMs && previous.stamp === stamp) return previous;
  const members = new Map();
  let finished = false;
  if (stamp) {
    try {
      const result = JSON.parse(readFileSync(summary, 'utf8'));
      finished = ['completed', 'failed', 'cancelled', 'canceled', 'stopped'].includes(result.status);
    } catch { return previous; }
  }
  if (size) {
    for (const line of readFileSync(journal, 'utf8').split('\n')) {
      if (!line) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const id = idOf(row?.agentId);
      const time = typeof row?.timestamp === 'number' ? row.timestamp : Date.parse(row?.timestamp);
      if (!id) continue;
      if (row.type === 'started') {
        const name = [label(row.phase), label(row.label)].filter(Boolean).join(' · ');
        members.set(id, { id, started: time, name: name || id.slice(-6), status: 'in_progress' });
      } else if (members.has(id) && ['result', 'error', 'failed', 'cancelled'].includes(row.type)) {
        members.get(id).ended = time;
        members.get(id).status = row.type === 'result' ? 'completed' : 'ended';
      }
    }
  }
  const data = { size, mtime: info?.mtimeMs, stamp, members, finished };
  cache.set(runId, data);
  return data;
}

function projectActivity(base, cache) {
  const agents = new Map(base.agents.map(agent => [agent.id, { ...agent }]));
  const steps = [];
  const tracked = new Set();
  for (const workflow of base.agents.filter(agent => agent.type === 'workflow')) {
    let data;
    try { data = workflowData(workflow, cache); } catch { continue; }
    if (!data) continue;
    if (data.finished) agents.get(workflow.id).status = 'ended';
    for (const member of data.members.values()) {
      const old = agents.get(member.id);
      const ended = data.finished || workflow.status === 'ended' || old?.status === 'ended';
      const status = ended && member.status === 'in_progress' ? 'ended' : member.status;
      agents.set(member.id, { ...member, parentId: workflow.id,
        started: member.started || old?.started, ended: member.ended || old?.ended,
        type: 'agent', status: status === 'in_progress' ? 'running' : 'ended' });
      steps.push({ ...member, id: '', status });
      tracked.add(member.id);
    }
  }
  const list = [...agents.values()];
  for (const agent of list) {
    if (agent.name === 'workflow-subagent' && !tracked.has(agent.id)) {
      steps.push({ id: '', name: agent.id.slice(-6), status: agent.status === 'running' ? 'in_progress' : 'ended' });
    }
  }
  const running = list.filter(item => item.status === 'running').length;
  const workflowActive = list.some(item => item.type === 'workflow' && ['submitted', 'background'].includes(item.status));
  list.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'));
  return { ...base, agents: list, steps: steps.concat(base.steps), running, workflowActive };
}

export function refreshActivity(state, dir, runner) {
  const file = runner?.activityFile;
  if (!runner?.running || !/^activity-[a-f0-9-]+\.jsonl$/.test(file)) {
    state.activity = undefined;
    return;
  }
  try {
    const path = join(dir, file);
    const instance = path + ':' + (runner.pid ?? '');
    const log = readActivity(path, state.activity?.instance === instance ? state.activity.log : null);
    const { base, cache, size } = log;
    if (state.activity?.log === log && !state.activity.hasWorkflow) return;
    const hasWorkflow = base.agents.some(agent => agent.type === 'workflow');
    state.activity = { file, instance, log, size, base, cache, hasWorkflow, ...projectActivity(base, cache) };
    if (state.area4Tab === 4) state.cursor = Math.max(0, Math.min(state.cursor, base.artifacts.length - 1));
    if (!state.scrollback?.targets && state.area5Tab === 4) state.cursor5 = Math.max(0, Math.min(state.cursor5, base.changes.length - 1));
  } catch {
    state.activity = undefined;
  }
}
