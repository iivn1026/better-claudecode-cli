import { EventEmitter } from 'node:events';
import { openArtifact } from '../src/data/turn-files.mjs';
import { renderTurnFiles } from '../src/tui/panes/turn-files.mjs';
import { renderFramedNative } from '../src/tui/framed-native.mjs';
import { formatCompactTabs } from '../src/tui/renderer.mjs';
import { getTheme } from '../src/core/themes.mjs';
import { recordActivity, refreshActivity } from '../src/data/activity.mjs';
import { activitySummary, renderSessionPane } from '../src/tui/panes/area5-session.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sessionArgs, buildRestartArgs } from '../src/launcher/claude-runner.mjs';
import { normalizeStatusPayload, readTelemetry, renderStatusLine } from '../src/statusline/index.mjs';
import { parseClaudeHistory, usesRelay } from '../src/data/claude.mjs';
import { splitNativeClaudeScreen } from '../src/backends/tmux-frame.mjs';
import { needsNativeCli, installShellHook, uninstallShellHook } from '../src/install/shell.mjs';

const binPath = fileURLToPath(new URL('../bin/better-claudecode-cli.mjs', import.meta.url));
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "Claude's 项目 "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const payload = {
  session_id: 'test',
  model: { display_name: 'Claude Sonnet' },
  context_window: {
    context_window_size: 10000, used_percentage: 42, total_output_tokens: 360,
    current_usage: { input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 10 },
  },
  cost: { total_cost_usd: 0.8, total_api_duration_ms: 3000 },
  rate_limits: {
    five_hour: { used_percentage: 68, resets_at: 2000000000 },
    seven_day: { used_percentage: 0 },
  },
};

test('official usage preserves window resets, cache hits and API-time throughput', () => {
  const metrics = normalizeStatusPayload(payload);
  assert.equal(metrics.requestCacheRate, 80);
  assert.equal(metrics.tps, 120);
  assert.equal(metrics.context.usedPercentage, 42);
  assert.equal(metrics.cost.usd, 0.8);
  assert.equal(metrics.quotas[0].remaining, 32);
  assert.equal(metrics.quotas[0].resetTime, 2000000000000);
  assert.equal(metrics.quotas[1].remaining, 100);
  assert.match(renderStatusLine(metrics, { color: false }), /5h 32%/);
});

test('DeepSeek input cache figures and missing fields', () => {
  const metrics = normalizeStatusPayload({
    model: 'deepseek-chat', context_window_size: 1000,
    usage: { prompt_cache_hit_tokens: 70, prompt_cache_miss_tokens: 30, completion_tokens: 88 },
    rate_limits: payload.rate_limits,
  });
  assert.equal(metrics.context.usedPercentage, 10);
  assert.equal(metrics.requestCacheRate, 70);
  assert.equal(metrics.tps, null);
  assert.doesNotMatch(renderStatusLine(metrics, { color: false }), /5h|↻|NaN/);
  assert.equal(normalizeStatusPayload({}).requestCacheRate, null);
});

test('custom and cloud backends hide Claude quota windows', t => {
  const dir = temp(t);
  const config = { CLAUDE_CONFIG_DIR: dir };
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: {
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:7777', ANTHROPIC_AUTH_TOKEN: 'local',
  } }));
  assert.equal(usesRelay(config), true);
  const official = { ...config, ANTHROPIC_BASE_URL: 'https://api.anthropic.com' };
  assert.equal(usesRelay(official), false);
  assert.equal(usesRelay({ ...official, CLAUDE_CODE_USE_VERTEX: '1' }), true);
});

test('Claude status command writes session-only telemetry and hides relay resets', t => {
  const dir = temp(t);
  const args = ['-r', 'sample', '--model', 'sonnet'];
  const launch = sessionArgs(args, dir, true);
  assert.deepEqual(launch.slice(2), args);
  const settings = JSON.parse(readFileSync(launch[1], 'utf8'));
  assert.deepEqual(Object.keys(settings), ['statusLine', 'hooks']);
  assert.match(settings.statusLine.command, /statusline --silent$/);
  assert.deepEqual(sessionArgs(['--settings=custom'], dir, true), ['--settings=custom']);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, BCC_CONFIG_DIR: dir, BCC_RUNTIME_DIR: dir,
    ANTHROPIC_BASE_URL: 'https://relay.example', ANTHROPIC_AUTH_TOKEN: 'secret-placeholder' };
  const result = spawnSync(process.execPath, [binPath, 'statusline', '--silent'], {
    input: JSON.stringify({ ...payload, transcript_path: join(dir, 'test.jsonl') }), encoding: 'utf8', env,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '');
  const tel = readTelemetry(dir);
  assert.equal(tel.transcriptPath, join(dir, 'test.jsonl'));
  assert.equal(tel.relay, true);
  assert.equal(tel.tps, 120);
  assert.deepEqual(tel.quotas, []);
  assert.ok(!JSON.stringify(tel).includes('secret-placeholder'));
});

test('history is scoped to a project, deduplicated and resumable', t => {
  const cwd = temp(t);
  const entry = { sessionId: 'aabbccdd-0000-0000-0000-112233445566', project: cwd, display: 'sample' };
  const lines = [entry, { ...entry, display: 'latest' }, { ...entry, project: tmpdir() }].map(e => JSON.stringify(e));
  const history = parseClaudeHistory('bad line\n' + lines.join('\n'), cwd);
  assert.equal(history.length, 1);
  assert.equal(history[0].title, 'latest');
  assert.deepEqual(buildRestartArgs({ action: 'resume_session', conversationId: history[0].id, targetDir: cwd }),
    { cwd, args: ['--resume', entry.sessionId] });
});

test('native prompt and trust dialog use distinct layouts', () => {
  const border = '─'.repeat(40);
  assert.equal(splitNativeClaudeScreen([border, '❯ hello', border]).overlay, false);
  assert.equal(splitNativeClaudeScreen([border, 'Trust this folder?', border]).overlay, true);
});

for (const shell of ['zsh', 'bash']) {
  const available = process.platform !== 'win32' && spawnSync(shell, ['--version']).status === 0;
  test(shell + ' intercepts interactive calls, preserving raw, management and print calls', { skip: !available }, t => {
    const dir = temp(t);
    const rc = join(dir, 'profile');
    const stub = join(dir, 'stub.mjs');
    writeFileSync(stub, 'console.log("deck " + process.argv.slice(2).join(" "))');
    writeFileSync(join(dir, 'claude'), '#!/bin/sh\necho "native $*"\n', { mode: 0o755 });
    writeFileSync(rc, '# original\n');
    installShellHook(rc, { binPath: stub });
    installShellHook(rc, { binPath: stub });
    const script = 'source "$1"; claude; claude -c --model sonnet; claude -p text; claude auth status; claude --raw -r';
    const result = spawnSync('python3', ['-c', 'import pty,sys; pty.spawn(sys.argv[1:])',
      shell, '-ic', script, shell, rc], {
      encoding: 'utf8', timeout: 10000,
      env: { ...process.env, HOME: dir, ZDOTDIR: dir, PATH: dir + ':' + process.env.PATH, BCC_INSIDE: '' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.replaceAll('\r', '').includes('deck --\ndeck -- -c --model sonnet\nnative -p text\nnative auth status\nnative -r'), result.stdout);
    uninstallShellHook(rc);
    assert.equal(readFileSync(rc, 'utf8'), '# original\n');
  });
}

test('argument values and literal prompts do not trigger noninteractive mode', () => {
  assert.equal(needsNativeCli(['--append-system-prompt', '-p']), false);
  assert.equal(needsNativeCli(['--', '--print']), false);
  assert.equal(needsNativeCli(['--model', 'sonnet', '-p', 'query']), true);
});

test('mode moves to area 3 without swallowing prompts or notices', () => {
  const border = '─'.repeat(40);
  for (const [prefix, mode] of [['⏵⏵ auto mode', 'Auto'], ['⏸ plan mode', 'Plan'], ['▶▶ accept edits', 'Accept Edits']]) {
    const screen = splitNativeClaudeScreen([border, '❯ hello', border,
      '\x1b[33m' + prefix + ' on\x1b[0m (shift+tab to cycle)'], { y: 3, x: 1 });
    assert.equal(screen.mode, mode);
    assert.deepEqual(screen.inputLines, ['❯ hello']);
    assert.equal(screen.cursor.y, 0);
  }
  const other = splitNativeClaudeScreen([border, '❯ plan mode on', border, '⏸ plan mode on · notice', '/help']);
  assert.deepEqual(other.inputLines, ['❯ plan mode on', 'notice', '/help']);
});

test('native activity hook records only display fields and scopes activity to one launch', t => {
  const dir = temp(t);
  const runner = { running: true, activityFile: 'activity-a.jsonl' };
  const state = { language: 'en' };
  const file = join(dir, runner.activityFile);
  const settings = JSON.parse(readFileSync(sessionArgs([], dir, true)[1], 'utf8'));
  const command = settings.hooks.SubagentStart[0].hooks[0].command;
  const result = spawnSync(command, {
    shell: true, encoding: 'utf8', env: { ...process.env, BCC_ACTIVITY_FILE: file },
    input: JSON.stringify({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore', prompt: 'private-prompt' }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.ok(!readFileSync(file, 'utf8').includes('private-prompt'));
  const send = (hook_event_name, fields) => {
    recordActivity({ hook_event_name, ...fields }, file);
    refreshActivity(state, dir, runner);
  };
  send('TaskCreated', { task_id: '1', task_subject: 'Review' });
  assert.equal(activitySummary(state), 'Agents 1 · Steps 0/1');
  send('PostToolUse', { tool_name: 'TaskUpdate', tool_input: { taskId: '1', status: 'in_progress' } });
  assert.equal(state.activity.steps[0].name, 'Review');
  assert.equal(state.activity.steps[0].status, 'in_progress');
  send('SubagentStop', { agent_id: 'a1' });
  send('TaskCompleted', { task_id: '1' });
  assert.equal(activitySummary(state), 'Steps 1/1');
  assert.equal(state.activity.agents[0].name, 'Explore');
  send('PostToolUse', { tool_name: 'TaskUpdate', tool_input: { taskId: '1', status: 'deleted' } });
  assert.equal(activitySummary(state), '');
  send('PostToolUse', { tool_name: 'Workflow', tool_input: { name: 'Check' }, tool_response: { taskId: 'w' } });
  send('Stop', { background_tasks: [{ id: 'w', type: 'workflow', name: 'Check' }] });
  assert.equal(state.activity.agents[0].status, 'background');
  send('Stop', { background_tasks: [] });
  assert.equal(state.activity.agents[0].status, 'ended');
  send('PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'test', status: 'pending' }] } });
  assert.equal(state.activity.steps.length, 1);
  send('SessionStart', { source: 'clear' });
  assert.equal(state.activity.agents.length, 0);
  assert.equal(state.activity.steps.length, 0);
  send('SubagentStart', { agent_id: 'a2' });
  refreshActivity(state, dir, { ...runner, activityFile: 'activity-b.jsonl' });
  assert.equal(state.activity, undefined);
});

test('manual and effort indicators leave a single prompt row, including narrow footers', () => {
  const border = '─'.repeat(40);
  for (const mode of ['manual mode', 'manual mode on', 'manul mode on', 'auto mode on']) {
    const screen = splitNativeClaudeScreen([border, '❯ ', border,
      '⏵⏵ ' + mode + ' (shift+tab to cycle)  ← for ag…', '             ● high · /effort']);
    assert.equal(screen.mode, mode.startsWith('auto') ? 'Auto' : 'Manual');
    assert.equal(screen.effort, 'High');
    assert.deepEqual(screen.inputLines, ['❯ ']);
  }
  const screen = splitNativeClaudeScreen([border, '❯ /', border, 'manual mode on', '← for agents', '/effort', '/help'],
    { x: 1, y: 6, visible: true });
  assert.deepEqual(screen.inputLines, ['❯ /', '/effort', '/help']);
  assert.equal(screen.cursor.y, 2);
});

test('only the native update warning maps to a transient border indicator', () => {
  const border = '─'.repeat(40);
  const warning = '✗ Auto-update failed · Run claude doctor';
  const lines = [warning, border, '❯ hello', border, 'manual mode on', 'Permission denied'];
  const screen = splitNativeClaudeScreen([...lines, '\x1b[31m' + warning + '\x1b[0m']);
  assert.equal(screen.updateFailed, true);
  assert.equal(screen.mode, 'Manual');
  assert.deepEqual(screen.chatLines, [warning]);
  assert.deepEqual(screen.inputLines, ['❯ hello', 'Permission denied']);
  assert.equal(splitNativeClaudeScreen(lines).updateFailed, false);
});

test('native resize removes only the duplicated first logo row and maps the cursor', () => {
  const border = '─'.repeat(42);
  const logo = ' ▐▛███▛█   ';
  const title = 'Claude Code v2.1.357';
  const lines = [logo + title, '           ' + title, logo + 'Model', '▝▜██████▀', border, '❯ hello', border];
  const screen = splitNativeClaudeScreen(lines, { x: 2, y: 5, visible: true });
  assert.deepEqual(screen.chatLines, lines.slice(1, 4));
  assert.equal(screen.cursor.area, 2);
  assert.equal(screen.cursor.y, 0);
  const text = [title, title, border, '❯ ', border];
  assert.deepEqual(splitNativeClaudeScreen(text).chatLines, [title, title]);
});

test('legacy provider data cannot replace native limits or add a relay amount', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'provider.json'), JSON.stringify({ relay: true, balance: { value: 12.35 } }));
  writeFileSync(join(dir, 'telemetry.json'), JSON.stringify(normalizeStatusPayload(payload)));
  const native = readTelemetry(dir);
  assert.match(renderStatusLine(native, { color: false, width: 80 }), /5h 32%.*100%/);
  const telemetry = { ...native, relay: true, balance: { value: 12.35 } };
  for (const language of ['en', 'zh']) {
    const card = renderStatusLine(telemetry, { language, color: false, width: 80 });
    assert.match(card, /TPS 120\.0/);
    assert.doesNotMatch(card, /5h|↻|Balance|余额|12\.35/);
    const pane = renderSessionPane({ telemetry, projectDir: '.', language }, 55, 20, getTheme('nord', false));
    assert.doesNotMatch(pane.join('\n'), /Balance|余额|12\.35/);
  }
});

test('Ultracode divider keeps the prompt separate and preserves independent effort and mode', () => {
  const divider = '─'.repeat(45) + ' \x1b[35multracode\x1b[0m ─';
  const plain = '─'.repeat(57);
  const lines = ['Ultracode on', divider, '❯ ', plain, '  ⏵⏵ auto mode on (shift+tab to cycle)'];
  const screen = splitNativeClaudeScreen([...lines, '  ● high · ultracode · /effort'], { x: 2, y: 2, visible: true });
  assert.equal(screen.overlay, false);
  assert.deepEqual(screen.chatLines, ['Ultracode on']);
  assert.deepEqual(screen.inputLines, ['❯ ']);
  assert.deepEqual(screen.cursor, { area: 2, x: 2, y: 0, visible: true });
  assert.equal(screen.mode, 'Auto');
  assert.equal(screen.effort, 'High');
  assert.equal(screen.ultracode, true);
  const wrapped = splitNativeClaudeScreen([...lines, '● high · ultracode · /eff', 'ort']);
  assert.equal(wrapped.effort, 'High');
  assert.deepEqual(wrapped.inputLines, ['❯ ']);
  assert.equal(splitNativeClaudeScreen(lines).ultracode, true);
  assert.equal(splitNativeClaudeScreen([plain, '❯ ', plain, '● high · /effort']).ultracode, false);
  assert.equal(splitNativeClaudeScreen([divider, '❯ ', plain, 'Enter to select']).overlay, true);
});

test('workflow journal updates agents and steps independently of Stop hook snapshots', t => {
  const dir = temp(t);
  const runner = { running: true, activityFile: 'activity-abc.jsonl' };
  const state = {};
  const runId = 'wf_abc-123';
  const transcriptDir = join(dir, 'subagents', 'workflows', runId);
  mkdirSync(transcriptDir, { recursive: true });
  const file = join(dir, runner.activityFile);
  const journal = join(transcriptDir, 'journal.jsonl');
  recordActivity({ hook_event_name: 'SubagentStart', agent_id: 'a', agent_type: 'workflow-subagent' }, file);
  recordActivity({ hook_event_name: 'PostToolUse', tool_name: 'Workflow',
    tool_response: { runId, taskId: 'w', workflowName: 'demo', transcriptDir } }, file);
  recordActivity({ hook_event_name: 'Stop', background_tasks: [{ type: 'workflow', id: 'w', name: 'demo' }] }, file);
  const rows = [
    { type: 'started', agentId: 'a', phase: 'Round', label: 'r1:alpha' },
    { type: 'started', agentId: 'b', phase: 'Round', label: 'r1:beta' },
    { type: 'result', agentId: 'b' },
  ];
  writeFileSync(journal, rows.map(row => JSON.stringify(row)).join('\n'));
  refreshActivity(state, dir, runner);
  assert.equal(state.activity.workflowActive, true);
  assert.equal(state.activity.running, 1);
  assert.equal(state.activity.steps.length, 2);
  assert.equal(state.activity.steps[0].name, 'Round · r1:alpha');
  assert.equal(state.activity.steps[1].status, 'completed');
  rows.push({ type: 'result', agentId: 'a' });
  writeFileSync(journal, rows.map(row => JSON.stringify(row)).join('\n'));
  refreshActivity(state, dir, runner);
  assert.equal(state.activity.running, 0);
  assert.equal(state.activity.workflowActive, true);
  mkdirSync(join(dir, 'workflows'));
  writeFileSync(join(dir, 'workflows', runId + '.json'), '{"status":"completed"}');
  refreshActivity(state, dir, runner);
  assert.equal(state.activity.workflowActive, false);
  assert.equal(activitySummary(state), '步骤 2/2');
});

test('native progress bar occupies a temporary metrics row and lights the agents tab', () => {
  const border = '─'.repeat(52);
  const bar = '○ sustained-30s-test  ▰▰▰▰▰▱▱▱ ↓ 68.6k';
  const state = { capturedLines: [border, '❯ ', border, '', bar], sidebarCollapsed: true,
    showResetRow: false, showKeyHintRow: false, focusArea: 2 };
  const theme = getTheme('nord', false);
  const live = renderFramedNative(state, 100, 30, theme);
  assert.equal(live.layout.box2InnerH, 1);
  assert.ok(live.lines.at(-2).includes(bar));
  assert.equal(live.lines.filter(row => row.includes(bar)).length, 1);
  state.capturedLines.pop();
  const idle = renderFramedNative(state, 100, 30, theme);
  assert.equal(idle.layout.box3H, live.layout.box3H - 1);
  assert.equal(idle.layout.ptyH, live.layout.ptyH);
  assert.ok(!idle.lines.join('').includes(bar));
  assert.match(formatCompactTabs(['Status', 'History', 'Agents'], 0, false, theme, 2), /●3/);
  assert.match(formatCompactTabs(['Status', 'History', 'Agents'], 2, true, theme, 2), /●Agents/);
});

test('turn changes reset on submit, session artifacts survive and open as literal paths', async t => {
  const dir = temp(t);
  const cwd = join(dir, 'project');
  mkdirSync(cwd);
  const runner = { running: true, activityFile: 'activity-ab.jsonl' };
  const state = { projectDir: cwd, cursor: 0, cursor5: 0, area4Tab: 4, area5Tab: 4 };
  const send = (hook_event_name, fields = {}) => {
    recordActivity({ cwd, hook_event_name, ...fields }, join(dir, runner.activityFile));
    refreshActivity(state, dir, runner);
  };
  const output = join(cwd, "报告 'A' [1].html");
  send('UserPromptSubmit');
  writeFileSync(output, 'report');
  send('PostToolUse', { tool_name: 'Write', tool_response: { type: 'create' }, tool_input: { file_path: output } });
  send('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: output } });
  send('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: 'index.js' } });
  assert.deepEqual(state.activity.artifacts, [output]);
  assert.deepEqual(state.activity.changes.map(f => f.action), ['add', 'edit']);
  const theme = getTheme('nord', false);
  assert.match(renderTurnFiles(state, 45, 6, theme, 4).join('\n'), /报告/);
  assert.match(renderTurnFiles(state, 45, 6, theme, 5).join('\n'), /修改 index.js/);
  for (const platform of ['win32', 'linux', 'darwin']) {
    const launch = (command, args, options) => {
      if (platform === 'win32') {
        assert.equal(options.env.BCC_OPEN_PATH, output);
        assert.ok(!args.join(' ').includes(output));
      } else {
        assert.equal(command, platform === 'darwin' ? '/usr/bin/open' : 'xdg-open');
        assert.deepEqual(args, [output]);
      }
      const process = new EventEmitter();
      queueMicrotask(() => process.emit('exit', 0));
      return process;
    };
    assert.equal(await openArtifact(output, launch, platform), true);
  }
  send('UserPromptSubmit');
  assert.deepEqual(state.activity.changes, []);
  assert.deepEqual(state.activity.artifacts, [output]);
  writeFileSync(join(cwd, 'existing.js'), 'unchanged');
  const shell = { tool_name: 'Bash', tool_use_id: 'tool-1' };
  send('PreToolUse', shell);
  rmSync(output);
  writeFileSync(join(cwd, 'diagram.svg'), 'output');
  send('PostToolUse', shell);
  assert.deepEqual(state.activity.changes.map(f => f.action).sort(), ['add', 'delete']);
  assert.deepEqual(state.activity.artifacts, [join(cwd, 'diagram.svg')]);
  assert.equal(await openArtifact(output), false);
});

test('metrics and session headers show the same full effort across tabs', () => {
  const border = '─'.repeat(60);
  const theme = getTheme('nord', false);
  const state = { capturedLines: [border, '❯ ', border], area4Tab: 4, area5Tab: 3,
    projectDir: '.', showResetRow: false, showKeyHintRow: false, focusArea: 2 };
  for (const [level, label] of Object.entries({ low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' })) {
    state.telemetry = normalizeStatusPayload({ effort: { level } });
    const { lines } = renderFramedNative(state, 70, 36, theme);
    assert.ok(lines.at(-3).includes(' ' + label + ' '));
    assert.ok(lines.some(line => line.includes('[步骤]') && line.includes(' ' + label + ' ')));
  }
  state.capturedLines.push('● xhigh · /effort');
  const { lines } = renderFramedNative(state, 140, 36, theme);
  assert.equal(lines.filter(line => line.includes(' XHigh ')).length, 2);
  assert.ok(!lines.join('').includes(' Max '));
});

test('active goal follows effort without exposing a joined update warning in the prompt', () => {
  const border = '─'.repeat(60);
  const capturedLines = [border, '❯ ', border, '⏵⏵ bypass permissions on · esc to interrupt',
    '✗ Auto-update failed · Run claude doctor\x1b[36m◎ /goal active (11m)\x1b[0m'];
  const nativeCursor = { x: 0, y: 4, visible: false };
  const split = splitNativeClaudeScreen(capturedLines, nativeCursor);
  assert.deepEqual(split.inputLines, ['❯ ']);
  assert.equal(split.interruptible, true);
  assert.equal(split.updateFailed, true);
  const state = { capturedLines, nativeCursor, area4Tab: 4, area5Tab: 3, projectDir: '.',
    telemetry: normalizeStatusPayload({ effort: { level: 'high' } }), showResetRow: false, showKeyHintRow: false };
  const frame = width => renderFramedNative(state, width, 30, getTheme('nord', false)).lines;
  assert.match(frame(140).at(-3), /! · Bypass Permissions · High · ⚑ \(11m\)/);
  assert.match(frame(60).at(-3), /High ⚑ \(11m\)/);
  capturedLines[4] = '● high · /effort · ◎ /goal active (1h 2m)';
  assert.match(frame(140).at(-3), /High · ⚑ \(1h 2m\)/);
  capturedLines.pop();
  assert.doesNotMatch(frame(140).join(''), /⚑/);
  assert.deepEqual(splitNativeClaudeScreen([border, '❯ /goal active (5m)', border]).inputLines, ['❯ /goal active (5m)']);
});

test('named sessions preserve the prompt, permission mode and scrollback after resume', () => {
  const border = '─'.repeat(48);
  const title = border + ' \x1b[90mrelease-v1-2-1\x1b[0m ─';
  const cursor = { x: 2, y: 2, visible: true };
  for (const [name, mode] of [['plan mode', 'Plan'], ['bypass permissions', 'Bypass Permissions'], ['auto mode', 'Auto']]) {
    const lines = ['chat', title, '❯ ', border, '⏵⏵ ' + name + ' on (shift+tab to cycle)'];
    if (mode === 'Bypass Permissions') lines.push('Checking for updates… ✗ Auto-update failed · Run claude doctor');
    const split = splitNativeClaudeScreen(lines, cursor);
    assert.equal(split.overlay, false);
    assert.equal(split.mode, mode);
    const parked = { x: 0, y: lines.length, visible: false };
    assert.equal(splitNativeClaudeScreen(lines, parked).overlay, false);
    assert.equal(splitNativeClaudeScreen([...lines, 'Select an option'], parked).overlay, true);
    assert.equal(split.updateFailed, mode === 'Bypass Permissions');
    assert.deepEqual(split.inputLines, ['❯ ']);
    assert.equal(split.cursor.area, 2);
    const state = { capturedLines: lines, nativeCursor: cursor, sidebarCollapsed: true, focusArea: 2,
      scrollback: { lines: ['older', 'chat'], offset: 1 } };
    const frame = renderFramedNative(state, 100, 30, getTheme('nord', false)).lines.join('\n');
    assert.match(frame, /older/);
    assert.match(frame, /release-v1-2-1/);
    assert.ok(frame.includes(mode));
    assert.doesNotMatch(frame, /Checking for updates|Auto-update failed/);
  }
  assert.equal(splitNativeClaudeScreen([title, '❯ choice', border, 'Enter to select']).overlay, true);
});
