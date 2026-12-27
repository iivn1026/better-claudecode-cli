import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createFramedInput } from '../src/tui/input.mjs';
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

test('focus reports are separate from keys and bracketed paste', () => {
  const focus = [];
  const input = [];
  const send = createFramedInput(event => input.push(event), value => focus.push(value));
  send(Buffer.from('\x1b['));
  send(Buffer.from('O\x1b[I\x1b[200~\x1b[O\x1b[201~'));
  assert.deepEqual(focus, [false, true]);
  assert.deepEqual(input.map(event => event.type), ['paste']);
});

test('iTerm2 pulses only during a turn and addresses the original tab', { skip: process.platform !== 'darwin' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bcc-it2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const helpers = join(dir, '.config', 'iterm2');
  mkdirSync(helpers, { recursive: true });
  const log = join(helpers, 'calls');
  writeFileSync(join(helpers, 'it2'), [
    '#!/bin/sh',
    'cd "$(dirname "$0")"',
    'if [ "$1" = session ]; then',
    '  if [ "$3" = tab.id ]; then echo 12; else cat selected; fi',
    '  exit 0',
    'fi',
    'echo "$@" >> calls',
  ].join('\n'), { mode: 0o700 });
  const id = '00000000-0000-0000-0000-000000000001';
  const tab = createTabStatus({ HOME: dir, TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t0p0:' + id });
  t.after(() => tab.close());
  writeFileSync(join(helpers, 'selected'), '12');
  assert.equal(await tab.isTabVisible(), true);
  writeFileSync(join(helpers, 'selected'), '23');
  assert.equal(await tab.isTabVisible(), false);
  const calls = () => readFileSync(log, 'utf8').trim().split('\n');
  await tab.update('working');
  for (let i = 0; i < 40 && calls().length < 2; i++) await delay(50);
  assert.match(calls()[0], /--dot-color #ffcc00/);
  assert.match(calls()[1], /--dot-color #926b00/);
  await tab.update('done');
  const finished = calls();
  assert.match(finished.at(-1), /--status done --dot-color #00d75f/);
  await delay(750);
  assert.deepEqual(calls(), finished);
  await tab.close();
  assert.match(calls().at(-1), /--status idle/);
  assert.ok(calls().every(line => line.includes('--session ' + id)));
});
