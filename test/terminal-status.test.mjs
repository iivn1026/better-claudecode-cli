import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScreenBuffer } from '../src/tui/renderer.mjs';
import { parseActivity, recordActivity } from '../src/data/activity.mjs';
import { createTabStatus } from '../src/backends/iterm2.mjs';

test('idle frames are silent and changed rows restore the prompt cursor', () => {
  const writes = [];
  const screen = new ScreenBuffer({ write: data => writes.push(data) });
  screen.enter();
  const cursor = { visible: true, row: 2, col: 3 };
  screen.render(['chat', '❯ '], cursor);
  writes.length = 0;
  screen.render(['chat', '❯ '], cursor);
  assert.equal(writes.length, 0);
  screen.render(['reply', '❯ '], cursor);
  assert.ok(writes.pop().endsWith('\x1b[2;3H\x1b[?25h'));
  screen.render(['reply', '❯ '], { ...cursor, col: 4 });
  assert.equal(writes.pop(), '\x1b[2;4H\x1b[?25h');
  screen.render(['reply', '❯ '], { visible: false });
  screen.render(['reply', '❯ '], { visible: false });
  assert.deepEqual(writes, ['\x1b[?25l']);
});

test('only main turn events change the tab status', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bcc-tab-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'activity.jsonl');
  function event(hook_event_name, extra = {}) {
    recordActivity({ hook_event_name, ...extra }, file);
    return parseActivity(readFileSync(file, 'utf8')).turnStatus;
  }
  assert.equal(event('UserPromptSubmit'), 'working');
  assert.equal(event('SubagentStop', { agent_id: 'sub' }), 'working');
  assert.equal(event('Stop', { agent_id: 'sub' }), 'working');
  assert.equal(event('Stop'), 'done');
  assert.equal(event('UserPromptSubmit'), 'working');
  assert.equal(event('Stop', { background_tasks: [] }), 'done');
  assert.equal(event('StopFailure'), 'error');
  assert.equal(event('SessionStart', { source: 'clear' }), 'idle');
  assert.equal(createTabStatus({ TERM_PROGRAM: 'iTerm.app' }), null);
});
