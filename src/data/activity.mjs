import { toolFiles, isArtifact } from './turn-files.mjs';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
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
      return id ? { type: 'agent', id, name: label(event.agent_type),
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
  const row = files.length ? { type: 'files', files } : activityEvent(event);
  if (row) appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
}

export function parseActivity(text) {
  let turns = 0;
  let turnStatus = 'idle';
  const agents = new Map();
  const steps = new Map();
  const changes = new Map();
  const artifacts = new Set();
  let todos = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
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
    } else if (row.type === 'files') {
      for (const file of row.files) {
        const created = changes.get(file.path)?.action === 'add';
        changes.set(file.path, created && file.action === 'edit' ? changes.get(file.path) : file);
        if (file.action === 'delete') artifacts.delete(file.path);
        else if (isArtifact(file.path)) artifacts.add(file.path);
      }
    } else if (row.type === 'done' || row.type === 'error') {
      turnStatus = row.type;
    } else if (row.type === 'background') {
      turnStatus = 'done';
      const live = new Set(row.tasks.map(task => task.id));
      for (const agent of agents.values()) {
        if (agent.name === 'workflow-subagent' && row.tasks.some(task => task.type === 'workflow')) continue;
        if (['running', 'background', 'submitted'].includes(agent.status) && !live.has(agent.id)) agent.status = 'ended';
      }
      for (const task of row.tasks) {
        if (task.type === 'subagent' && agents.get(task.id)?.status === 'ended') continue;
        agents.set(task.id, { ...agents.get(task.id), ...task, status: task.type === 'workflow' ? 'background' : 'running' });
      }
    } else if (row.type === 'todos') {
      todos = row.items;
    } else if (row.id) {
      const list = row.type === 'step' ? steps : agents;
      if (row.status === 'deleted') {
        list.delete(row.id);
        continue;
      }
      const old = list.get(row.id);
      list.set(row.id, { ...row, name: row.name || old?.name || row.id,
        status: row.status || old?.status || 'pending' });
    }
  }
  return {
    turns, turnStatus, agents: [...agents.values()].reverse(), steps: [...steps.values(), ...todos],
    changes: [...changes.values()], artifacts: [...artifacts],
  };
}

// The workflow journal is updated during a run. Its final summary can arrive
// after the last hook, so check both even when the hook log is unchanged.
function workflowData(workflow, cache) {
  const { sessionDir, runId } = workflow;
  if (!sessionDir || !/^wf_[\w-]+$/.test(runId)) return null;
  const journal = join(sessionDir, 'subagents', 'workflows', runId, 'journal.jsonl');
  const summary = join(sessionDir, 'workflows', runId + '.json');
  const size = statSync(journal, { throwIfNoEntry: false })?.size || 0;
  const stamp = statSync(summary, { throwIfNoEntry: false })?.mtimeMs;
  const previous = cache.get(runId);
  if (previous && previous.size === size && previous.stamp === stamp) return previous;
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
      const id = idOf(row.agentId);
      if (!id) continue;
      if (row.type === 'started') {
        const name = [label(row.phase), label(row.label)].filter(Boolean).join(' · ');
        members.set(id, { id, name: name || id.slice(-6), status: 'in_progress' });
      } else if (members.has(id) && ['result', 'error', 'failed', 'cancelled'].includes(row.type)) {
        members.get(id).status = row.type === 'result' ? 'completed' : 'ended';
      }
    }
  }
  const data = { size, stamp, members, finished };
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
      agents.set(member.id, { ...member, type: 'agent', status: status === 'in_progress' ? 'running' : 'ended' });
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
    const size = statSync(path).size;
    const old = state.activity?.file === file ? state.activity : null;
    const cache = old?.cache || new Map();
    const base = old?.size === size ? old.base : parseActivity(readFileSync(path, 'utf8'));
    state.activity = { file, size, base, cache, ...projectActivity(base, cache) };
    if (state.area4Tab === 4) state.cursor = Math.max(0, Math.min(state.cursor, base.artifacts.length - 1));
    if (state.area5Tab === 4) state.cursor5 = Math.max(0, Math.min(state.cursor5, base.changes.length - 1));
  } catch {
    state.activity = undefined;
  }
}
