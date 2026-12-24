import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildTmuxConfigLines, hasTmux, parseTmuxMajorMinor } from '../src/backends/tmux.mjs';
import { TmuxNativeBridge } from '../src/backends/tmux-frame.mjs';

test('tmux split config only enables options supported by the installed version', () => {
  const options = version => buildTmuxConfigLines(parseTmuxMajorMinor(version));
  assert.ok(!options('tmux 3.2a').includes('set -g allow-passthrough on'));
  assert.ok(options('tmux 3.3a').includes('set -g allow-passthrough on'));
  assert.ok(!options('tmux 3.3a').includes('set -g pane-border-lines spaces'));
  assert.ok(options('tmux next-3.4').includes('set -g pane-border-lines spaces'));
});

test('tmux framed runner preserves Unicode paths, arguments and session config', {
  skip: !hasTmux(), timeout: 8000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "deck's 项目 "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binPath = join(dir, 'test runner.mjs');
  writeFileSync(binPath, `
    import { writeFileSync } from 'node:fs';
    writeFileSync('result.json', JSON.stringify({
      arg: process.argv.at(-1),
      config: process.env.BCC_CONFIG_DIR,
    }));
    for (let i = 0; i < 100; i++) console.log('history ' + i);
    console.log('─'.repeat(40) + ' release-v1-2-1 ─');
    console.log('❯ current input');
    console.log('─'.repeat(40));
    console.log('⏵⏵ bypass permissions on (shift+tab to cycle)');
    process.stdin.resume();
  `);
  const arg = "含 空格 'single' $dollar";
  const bridge = new TmuxNativeBridge({
    sessionId: 'path-test-' + process.pid, binPath, cwd: dir, claudeArgs: [arg],
  });
  const previous = process.env.BCC_CONFIG_DIR;
  try {
    process.env.BCC_CONFIG_DIR = dir;
    bridge.start();
  } finally {
    if (previous === undefined) delete process.env.BCC_CONFIG_DIR;
    else process.env.BCC_CONFIG_DIR = previous;
  }
  t.after(() => bridge.close());
  assert.equal(execFileSync(bridge.tmux, ['-L', bridge.socket, 'show-options', '-sv', 'focus-events'], { encoding: 'utf8' }).trim(), 'on');
  const output = join(dir, 'result.json');
  for (let i = 0; i < 80 && !existsSync(output); i++) await delay(50);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), { arg, config: dir });
  let history = [];
  for (let i = 0; i < 40 && !history.length; i++) {
    history = await bridge.captureChatHistory();
    if (!history.length) await delay(25);
  }
  assert.deepEqual(history, Array.from({ length: 100 }, (_, i) => 'history ' + i));
  const frame = await bridge.captureFrame();
  assert.equal(frame.mouse, false);
  assert.ok(frame.lines.includes('❯ current input'));
});

test('WezTerm split preserves argument boundaries and restores the left pane', {
  skip: process.platform === 'win32',
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'wezterm stub '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const command = join(dir, 'wezterm');
  const log = join(dir, 'calls.jsonl');
  const runner = join(dir, 'runner stub.mjs');
  const record = `
    const args = process.argv.slice(2);
    const input = args.includes('send-text') ? readFileSync(0, 'utf8') : '';
    appendFileSync(process.env.TEST_CALLS, JSON.stringify({ args, input }) + '\\n');
  `;
  writeFileSync(command, '#!/usr/bin/env node\nconst { appendFileSync, readFileSync } = require("node:fs");\n' + record, { mode: 0o755 });
  writeFileSync(runner, 'import { appendFileSync, readFileSync } from "node:fs";\n' + record);
  const backend = new URL('../src/backends/wezterm.mjs', import.meta.url);
  const args = { cwd: dir, binPath: runner, sessionId: 'unit', claudeArgs: ['--add-dir', '中文 path'] };
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { launchWezTerm, sendInputToWezTermLeft } from ${JSON.stringify(backend.href)};
    launchWezTerm(${JSON.stringify(args)});
    sendInputToWezTermLeft('--example 中文', '0');
  `], {
    env: { ...process.env, WEZTERM_EXECUTABLE: command + '-gui', WEZTERM_PANE: '0', TEST_CALLS: log },
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls[0].args.slice(0, 7), ['cli', 'split-pane', '--right', '--percent', '30', '--cwd', dir]);
  assert.deepEqual(calls[1].args, ['cli', 'activate-pane', '--pane-id', '0']);
  assert.deepEqual(calls[2].args.slice(-3), ['--', '--add-dir', '中文 path']);
  assert.equal(calls[3].input, '--example 中文');
});
