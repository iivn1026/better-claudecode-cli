import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTheme } from '../src/core/themes.mjs';
import { splitNativeClaudeScreen } from '../src/backends/tmux-frame.mjs';
import { refreshTurns } from '../src/data/chat-turns.mjs';
import { shellOutput, shellRows } from '../src/data/shell-tasks.mjs';
import { nativeTaskPanel } from '../src/tui/panes/shell-detail.mjs';
import { renderFramedNative } from '../src/tui/framed-native.mjs';

const border = '─'.repeat(50);
const screen = (footer, draft = '') => ['chat', border, '❯ ' + draft, border, footer];
const theme = getTheme('nord', false);
const state = { language: 'en', focusArea: 5, area4Tab: 4, area5Tab: 0, cursor5: 0,
  projectDir: '.', showKeyHintRow: false, showResetRow: false, nativeCursor: { y: 4 } };

test('shell footer moves to Status, preserves mode and collapses after completion', () => {
  for (const focused of [false, true]) {
    const line = focused ? '⏵⏵ bypass permissions on · 1 shell · enter to view tasks'
      : '  1 shell · esc to interrupt · ↓ to manage';
    const capturedLines = screen(line);
    const split = splitNativeClaudeScreen(capturedLines, state.nativeCursor);
    assert.equal(split.tasksFocused, focused);
    assert.equal(split.interruptible, !focused);
    assert.deepEqual(split.inputLines, ['❯ ']);
    if (focused) assert.equal(split.mode, 'Bypass Permissions');
    const frame = renderFramedNative({ ...state, capturedLines }, 115, 31, theme);
    assert.equal(frame.layout.box2InnerH, 1);
    assert.match(frame.lines.join('\n'), /Background · Enter/);
    assert.match(frame.lines.join('\n'), /1 shell/);
    assert.doesNotMatch(frame.lines.join('\n'), /to manage|to view tasks/);
  }
  const idle = renderFramedNative({ ...state, capturedLines: screen('auto mode on') }, 115, 31, theme);
  assert.doesNotMatch(idle.lines.join('\n'), /Background · Enter/);
});

test('two named shell tasks support output updates, selection, redaction and completion', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bcc-shell-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.jsonl');
  mkdirSync(join(dir, 'session', 'tasks'), { recursive: true });
  const add = record => appendFileSync(file, JSON.stringify(record) + '\n');
  const local = { ...state, telemetry: { conversationId: 'session', transcriptPath: file },
    shellCount: 2, cursor5: 1, capturedLines: screen('2 shells · ↓ to manage', 'draft') };
  for (const id of ['first', 'second']) {
    const input = { description: 'Build ' + id, command: 'export VM_PASS=private && make' };
    add({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } });
    add({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] },
      toolUseResult: { backgroundTaskId: id, backgroundOutputPath: join(dir, 'session', 'tasks', id + '.output') } });
  }
  await refreshTurns(local);
  const task = shellRows(local)[1];
  assert.equal(task.name, 'Build second');
  assert.equal(shellOutput(task), '');
  writeFileSync(task.output, 'done TOKEN=private');
  local.shellView = { task, scroll: 0, output: shellOutput(task) };
  const frame = renderFramedNative(local, 120, 36, theme).lines.join('\n');
  assert.match(frame, /Build second/);
  assert.match(frame, /done TOKEN=\*\*\*/);
  assert.doesNotMatch(frame, /private/);
  assert.match(frame, /❯ draft/);
  add({ type: 'attachment', attachment: { prompt: '<task-notification><task-id>first</task-id><status>completed</status></task-notification>' } });
  await refreshTurns(local);
  local.shellCount = 1;
  assert.deepEqual(shellRows(local).map(t => t.id), ['second']);
});

test('native shell manager remains in area 1 and preserves the prompt in area 2', () => {
  const capturedLines = [border, 'Build demo', 'shell', 'Status: running', 'Runtime: 10s',
    'Command: VM_PASS=private', 'Output', 'ok', '← to go back · x to stop · esc to close'];
  assert.equal(nativeTaskPanel(capturedLines), true);
  const taskPanel = splitNativeClaudeScreen(screen('1 shell · ↓ to manage', 'draft'));
  const frame = renderFramedNative({ ...state, taskPanel, capturedLines }, 120, 34, theme);
  assert.match(frame.lines[frame.layout.box1H + 1], /❯ draft/);
  assert.match(frame.lines.join('\n'), /x to stop/);
  assert.doesNotMatch(frame.lines.join('\n'), /private/);
});

test('interrupt hint stays on the prompt border and disappears on idle', () => {
  const capturedLines = [border + ' long-session-name-for-a-narrow-terminal ─', '❯ draft', border];
  const colored = getTheme('nord', true);
  for (const nativeHint of ['esc to interrupt', 'Esc 打断', '按 Esc 以中断', '按下 Esc 键中断']) {
    capturedLines.push('\x1b[90m' + nativeHint + '\x1b[0m');
    for (const [language, hint] of [['en', 'Esc to interrupt'], ['zh', 'Esc 打断']]) {
      const { lines, layout } = renderFramedNative({ ...state, language, capturedLines }, 60, 30, colored);
      assert.ok(lines[layout.box1H].includes(colored.muted(hint)));
      assert.equal(layout.box2InnerH, 1);
      assert.match(lines[layout.box1H + 1], /draft/);
    }
    capturedLines.pop();
  }
  assert.deepEqual(splitNativeClaudeScreen(screen('Esc 返回')).inputLines, ['❯ ', 'Esc 返回']);
  const idle = renderFramedNative({ ...state, capturedLines }, 60, 30, theme);
  assert.doesNotMatch(idle.lines.join(''), /Esc to interrupt/i);
});
