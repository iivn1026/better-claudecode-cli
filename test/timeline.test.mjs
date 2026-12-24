import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refreshTimeline } from '../src/data/timeline.mjs';
import { renderSessionTab, sessionRows, activitySummary } from '../src/tui/panes/area5-session.mjs';
import { getTheme } from '../src/core/themes.mjs';
import { displayWidth } from '../src/core/text.mjs';

const theme = getTheme('nord', false);
const row = (type, content) => JSON.stringify({ type, message: { content } }) + '\n';

test('Steps tracks tool results, deduplicates events and resets on session change', t => {
  const dir = mkdtempSync(join(tmpdir(), 'timeline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.jsonl');
  const state = { area5Tab: 3, projectDir: dir, cursor5: 0,
    telemetry: { conversationId: 'session', transcriptPath: file } };
  const tool = { type: 'tool_use', id: 'a', name: 'Read', input: { file_path: join(dir, '代码.js') } };
  writeFileSync(file, row('user', 'check token=private') + 'broken\n' + row('assistant', [tool, tool]));
  refreshTimeline(state);
  assert.equal(sessionRows(state).length, 2);
  assert.equal(state.timeline.events[0].detail, '代码.js');
  assert.equal(state.timeline.events[0].status, 'pending');
  const result = row('user', [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'private' }]);
  appendFileSync(file, result.slice(0, 12));
  refreshTimeline(state);
  appendFileSync(file, result.slice(12) + row('assistant', [
    { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'echo private' } },
  ]));
  refreshTimeline(state);
  refreshTimeline(state);
  const lines = renderSessionTab(state, 40, 6, theme);
  assert.match(lines[1], /执行时间轴/);
  assert.match(lines[2], /#3 Bash "echo"/);
  assert.match(lines[3], /× #2 Read/);
  assert.doesNotMatch(JSON.stringify(state.timeline.events), /private/);
  state.telemetry.conversationId = 'other';
  refreshTimeline(state);
  assert.deepEqual(sessionRows(state), []);
});

test('Steps reserves space for the timeline and scrolls independently of task totals', () => {
  const steps = Array.from({ length: 8 }, (_, id) => ({ id, status: 'completed', name: 'Task' }));
  const events = steps.map(({ id }) => ({ number: 8 - id, name: 'Edit', detail: '文件内容', status: 'completed' }));
  const state = { area5Tab: 3, language: 'en', cursor5: 15, paneFocused: true, activeArea: 5,
    activity: { steps }, timeline: { events } };
  const lines = renderSessionTab(state, 16, 6, theme);
  assert.equal(lines.length, 6);
  assert.match(lines[3], /Execution/);
  assert.match(lines[5], /#1 Edit/);
  assert.ok(lines.every(line => displayWidth(line) <= 16));
  assert.equal(activitySummary(state), 'Steps 8/8');
});
