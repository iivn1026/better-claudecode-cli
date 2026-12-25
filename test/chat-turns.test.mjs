import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFramedInput } from '../src/tui/input.mjs';
import { refreshTurns, turnTargets, turnPreview } from '../src/data/chat-turns.mjs';
import { renderFramedNative } from '../src/tui/framed-native.mjs';
import { getTheme } from '../src/core/themes.mjs';
import { parseActivity } from '../src/data/activity.mjs';

test('Alt arrows survive split reads and preserve native Shift arrows and paste', () => {
  const events = [];
  const send = createFramedInput(e => events.push(e));
  for (const piece of ['\x1b[1;', '3A\x1b[1;3B', '\x1b\x1b[', 'A', '\x1b[1;2A', '\x1b[200~\x1b[1;3B\x1b[201~']) {
    send(Buffer.from(piece));
  }
  assert.deepEqual(events.slice(0, 3).map(e => e.name), ['alt_up', 'alt_down', 'alt_up']);
  assert.equal(events[3].raw.toString(), '\x1b[1;2A');
  assert.equal(events[4].type, 'paste');
});

test('resume counts distinct main prompts and reads later complete records once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'turns-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'abc.jsonl');
  const state = { telemetry: { conversationId: 'abc', transcriptPath: file } };
  const row = (content, attrs = {}) => JSON.stringify({ type: 'user', message: { content }, ...attrs }) + '\n';
  writeFileSync(file, row('第一问', { promptId: 'one' }) + row('duplicate', { promptId: 'one' }) +
    row('answer', { type: 'assistant' }) + row('metadata', { isMeta: true }) +
    row('summary', { isCompactSummary: true }) + row('agent', { isSidechain: true }) +
    row([{ type: 'tool_result', content: 'ignored' }]) + row('<command-name>/help</command-name>'));
  const next = row([{ type: 'text', text: '再问' }]);
  appendFileSync(file, next.slice(0, 9));
  await refreshTurns(state);
  assert.equal(state.turnIndex.turns.length, 1);
  appendFileSync(file, next.slice(9) + row('再问'));
  await Promise.all([refreshTurns(state), refreshTurns(state)]);
  const targets = turnTargets(['\x1b[32m❯ 再问\x1b[0m', '● ok', '❯ 再问'], state.turnIndex.turns);
  assert.deepEqual(targets.map(t => t.row), [undefined, 0, 2]);
  assert.deepEqual(turnPreview(targets[0], 32), ['❯ 第一问', '● answer']);
  state.telemetry = {};
  await refreshTurns(state);
  assert.equal(state.turnIndex, null);
  assert.equal(parseActivity('{"type":"turn"}\n{"type":"reset"}\n{"type":"turn"}').turns, 1);
});

test('turn header and prompt stay aligned even when the selected turn is short', () => {
  const border = '─'.repeat(48);
  const lines = ['❯ first', '● answer', '❯ last', '● end'];
  const state = { capturedLines: [...lines, border, '❯ draft', border], sidebarCollapsed: true, focusArea: 2 };
  const draw = () => renderFramedNative(state, 90, 28, getTheme('nord', false)).lines;
  assert.match(draw()[0], /2 轮/);
  state.scrollback = { lines, top: 2, selected: 1 };
  assert.match(draw()[0], /第 2\/2 轮/);
  assert.match(draw()[1], /❯ last/);
  assert.match(draw().join(''), /❯ draft/);
  state.language = 'en';
  assert.match(draw()[0], /Turns 2\/2/);
});
