import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseActivity, refreshActivity } from '../src/data/activity.mjs';
import { createFramedInput } from '../src/tui/input.mjs';
import { saveConfig, loadConfig } from '../src/core/config.mjs';
import { readSession, projectUsage, projectHistory, searchSessions, toggleFavorite, exportMarkdown, exportPath } from '../src/data/session-review.mjs';
import { createTurnNavigation } from '../src/tui/turn-navigation.mjs';
import { agentRows } from '../src/tui/panes/agents.mjs';
import { handleSessionKey, createReview } from '../src/tui/review.mjs';
import { renderSessionTab } from '../src/tui/panes/area5-session.mjs';
import { getTheme } from '../src/core/themes.mjs';
import { displayWidth } from '../src/core/text.mjs';
import { commandFrame, createCommands } from '../src/tui/commands.mjs';
import { refreshTimeline } from '../src/data/timeline.mjs';
import { setTimeout as delay } from 'node:timers/promises';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'review-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return { cwd, env: { BCC_CONFIG_DIR: cwd, CLAUDE_CONFIG_DIR: cwd },
    telemetry: { conversationId: 'demo', transcriptPath: join(cwd, 'demo.jsonl') } };
}

test('activity consumes each byte once, even a split UTF-8 sequence, resets and rotation', t => {
  const { cwd } = fixture(t);
  const runner = { running: true, activityFile: 'activity-ab.jsonl' };
  const file = join(cwd, runner.activityFile);
  const state = {};
  const check = expected => {
    refreshActivity(state, cwd, runner);
    assert.deepEqual(state.activity.base, parseActivity(expected));
  };
  const row = '{"type":"agent","id":"a","name":"中文"}\r\n';
  const data = Buffer.from(row);
  const cut = data.indexOf('中') + 1;
  writeFileSync(file, data.subarray(0, cut));
  check('');
  appendFileSync(file, data.subarray(cut));
  check(row);
  assert.equal(state.activity.log.bytesRead, data.length - cut);
  const suffix = 'bad\n{"type":"turn"}\n{"type":"reset"}\n{"type":"turn"}\n';
  appendFileSync(file, suffix);
  check(row + suffix);
  writeFileSync(file, row);
  check(row);
  writeFileSync(file, row.replace('中文', '测试'));
  const timestamps = statSync(file);
  state.activity.log.mtimeMs = timestamps.mtimeMs;
  state.activity.log.ctimeMs = timestamps.ctimeMs;
  check(row.replace('中文', '测试'));
  renameSync(file, file + '.old');
  writeFileSync(file, suffix);
  check(suffix);
  refreshActivity(state, cwd, { running: false });
  assert.equal(state.activity, undefined);
});

test('F6 alone opens commands and native controls, slash, paste survive fragmentation', () => {
  const events = [];
  const input = createFramedInput(e => events.push(e));
  for (const part of ['\x1b[1','7~','\x10\x1b[A/\r','\x1b[200~\x1b[17~\x1b[201~']) input(Buffer.from(part));
  assert.equal(events[0].name, 'f6');
  assert.deepEqual(Buffer.concat(events.slice(1).map(e => e.raw)), Buffer.from('\x10\x1b[A/\r\x1b[200~\x1b[17~\x1b[201~'));
});

test('layout saves preserve unknown preferences', t => {
  const { env, cwd } = fixture(t);
  const file = join(cwd, 'config.json');
  writeFileSync(file, '{"future":true}');
  saveConfig({ topPercent: 60 }, env);
  assert.equal(loadConfig(env).topPercent, 60);
  assert.equal(JSON.parse(readFileSync(file)).future, true);
});

function turnRecords(number) {
  const id = 'edit-' + number;
  return [
    { type: 'user', promptId: 'q' + number, message: { content: '提问 ' + number } },
    { type: 'assistant', message: { id, usage: { input_tokens: 3, output_tokens: 0 }, content: [
      { type: 'tool_use', name: 'Edit', id, input: { file_path: 'file.txt', old_string: 'v' + (number - 1), new_string: 'v' + number } },
    ] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } },
    { type: 'assistant', message: { id, stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 5 }, content: '内容 API_KEY=private-example' } },
  ].map(row => JSON.stringify(row) + '\n').join('');
}

test('review stays anchored on turn one during append and uses the matching tool result', async t => {
  const ctx = fixture(t);
  writeFileSync(ctx.telemetry.transcriptPath, [1, 2, 3].map(turnRecords).join(''));
  const nav = createTurnNavigation(ctx, { captureChatHistory: async () => [] }, () => ({ box1InnerW: 50 }), () => {});
  await nav.jumpTurn(-3);
  assert.equal(ctx.scrollback.selected, 0);
  appendFileSync(ctx.telemetry.transcriptPath, turnRecords(4));
  const turns = await readSession(ctx, 'demo');
  assert.equal(ctx.scrollback.selected, 0);
  assert.equal(turns.length, 4);
  assert.deepEqual(turns[0].changes[0].diff, ['-v0', '+v1']);
  assert.equal(turns[0].usage.output, 5);
  const path = exportPath(ctx, 'demo');
  await exportMarkdown(path, [turns[0]], { body: true, diff: true });
  const text = readFileSync(path, 'utf8');
  assert.match(text, /\+v1/);
  assert.doesNotMatch(text, /private-example|提问 2/);
  await assert.rejects(exportMarkdown(path, turns, {}), { code: 'EEXIST' });
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('history scans beyond 30, searches replies, cancels, preserves orphan favorites', async t => {
  const ctx = fixture(t);
  const log = join(ctx.cwd, 'history.jsonl');
  writeFileSync(log, Array.from({ length: 55 }, (_, i) => JSON.stringify({ sessionId: 'id'+i, timestamp: i, project: ctx.cwd, display: 'test' })).join('\n'));
  writeFileSync(ctx.telemetry.transcriptPath, turnRecords(1));
  const items = await projectHistory(ctx);
  assert.equal(items.length, 56);
  const [item] = await searchSessions(ctx, items, '内容');
  assert.equal(item.id, 'demo');
  await toggleFavorite(item, ctx.env);
  rmSync(ctx.telemetry.transcriptPath);
  const saved = await projectHistory(ctx);
  assert.equal(saved[0].favorite, true);
  await toggleFavorite(saved[0], ctx.env);
  assert.equal((await projectHistory(ctx)).length, 55);
  await assert.rejects(searchSessions({ ...ctx, signal: AbortSignal.abort() }, items, 'a'));
});

test('project usage deduplicates messages, tracks cumulative usage and unknown costs', async t => {
  const ctx = fixture(t);
  writeFileSync(ctx.telemetry.transcriptPath, turnRecords(1));
  const usage = await projectUsage(ctx);
  assert.equal(usage.usd, null);
  assert.equal(usage.input, 3);
  assert.equal(usage.output, 5);
  for (const n of [4, 7, 7]) appendFileSync(ctx.telemetry.transcriptPath, JSON.stringify({
    cost: { total_cost_usd: 0 }, context_window: { total_input_tokens: n },
  }) + '\n');
  const updated = await projectUsage(ctx);
  assert.equal(updated.input, 7);
  assert.equal(updated.usd, 0);
});

const theme = getTheme('nord', false);

test('partial timeline line followed by another event at a 128 KiB boundary', t => {
  const ctx = fixture(t);
  const state = { area5Tab: 3, telemetry: ctx.telemetry };
  const item = JSON.stringify({ type: 'user', message: { content: '中文' } });
  const prefix = '\n'.repeat(128 * 1024 - Buffer.byteLength(item.split('中')[0]) - 1);
  writeFileSync(ctx.telemetry.transcriptPath, prefix + item + '\n' + item + '\n');
  refreshTimeline(state);
  assert.equal(state.timeline.loading, true);
  refreshTimeline(state);
  assert.equal(state.timeline.loading, false);
  assert.deepEqual(state.timeline.events.map(row => row.detail), ['中文', '中文']);
});

test('large activity inputs yield, skip unchanged bytes and reset with runner identity', t => {
  const { cwd } = fixture(t);
  const state = {};
  const runner = { pid: 1, running: true, activityFile: 'activity-ff.jsonl' };
  const file = join(cwd, runner.activityFile);
  const text = '{"type":"turn"}\n'.repeat(20000);
  writeFileSync(file, text);
  refreshActivity(state, cwd, runner);
  assert.equal(state.activity.log.loading, true);
  while (state.activity.log.loading) refreshActivity(state, cwd, runner);
  assert.deepEqual(state.activity.base, parseActivity(text));
  refreshActivity(state, cwd, runner);
  assert.equal(state.activity.log.bytesRead, 0);
  assert.equal(state.activity.log.verificationBytes, 128);
  writeFileSync(file, '{"type":"reset"}\n' + text);
  refreshActivity(state, cwd, { ...runner, pid: 2 });
  assert.equal(state.activity.log.loading, true);
  assert.equal(state.activity.turns, 0);
});

test('late agent starts retain stop times, orphan groups and folding use IDs', () => {
  const state = { area5Tab: 2, cursor5: 0, language: 'en' };
  assert.match(renderSessionTab(state, 48, 10, theme).join(' '), /require hooks/);
  state.activity = parseActivity([
    { type: 'agent', id: 'child', status: 'ended', at: 6000 },
    { type: 'agent', id: 'child', parentId: 'root', status: 'running', name: 'Review', at: 2000 },
    { type: 'agent', id: 'other', parentId: 'missing', status: 'running', at: 1000 },
    { type: 'agent', id: 'root', status: 'running', name: 'Build', at: 1000 },
  ].map(row => JSON.stringify(row)).join('\n'));
  assert.equal(agentRows(state)[1].depth, 1);
  assert.equal(agentRows(state)[2].orphan, true);
  assert.match(renderSessionTab(state, 48, 10, theme).join(' '), /Ended 4s Review/);
  handleSessionKey(state, 'left', null, () => {});
  assert.deepEqual(agentRows(state).map(a => a.id), ['root', 'other']);
  handleSessionKey(state, 'right', null, () => {});
  assert.equal(agentRows(state).length, 3);
});

test('review selection survives an appended turn and returns to the previous tab', async t => {
  const ctx = fixture(t);
  const state = { projectDir: ctx.cwd, telemetry: ctx.telemetry, area5Tab: 1, cursor5: 3 };
  writeFileSync(ctx.telemetry.transcriptPath, [1, 2, 3].map(turnRecords).join(''));
  let ready;
  const loaded = new Promise(resolve => { ready = resolve; });
  const review = createReview(state, ctx.env, ready);
  const nav = createTurnNavigation(state, { captureChatHistory: async () => [] },
    () => ({ box1InnerW: 60 }), review.sync);
  await nav.jumpTurn(-3);
  await loaded;
  const first = state.review.turn;
  assert.equal(first.key, 'q1');
  assert.equal(state.area5Tab, 4);
  appendFileSync(ctx.telemetry.transcriptPath, turnRecords(4));
  review.sync();
  assert.equal(state.review.turn, first);
  await nav.jumpTurn(3);
  assert.equal(state.review.target.key, 'q4');
  await nav.jumpTurn(1);
  assert.equal(state.review, null);
  assert.equal(state.area5Tab, 1);
  assert.equal(state.cursor5, 3);
});

test('F6 handles resize, focus, preview, save and interrupted searches', async t => {
  const ctx = fixture(t);
  const state = { projectDir: ctx.cwd, telemetry: ctx.telemetry, language: 'zh', rightPercent: 38, topPercent: 45, focusArea: 5 };
  const draw = () => {
    if (!state.panel) return;
    for (const [w,h] of [[80,24],[116,30],[160,48],[80,24]]) {
      const frame = commandFrame(state.panel, w, h, theme);
      assert.equal(frame.length, h);
      assert.ok(frame.every(line => displayWidth(line) === w));
    }
  };
  const commands = createCommands({ state, env: ctx.env, draw, framed: true, activate: () => {} });
  const key = name => commands.handle({ name });
  key('f6');
  commands.handle({ type: 'text', raw: Buffer.from('布局') });
  key('enter');
  key('right');
  assert.equal(state.rightPercent, 38);
  key('down');
  key('down');
  key('enter');
  key('down');
  key('enter');
  assert.equal(loadConfig(ctx.env).sidebarWidthPercent, 40);
  assert.equal(state.topPercent, 52);
  commands.open('history');
  key('esc');
  await delay(120);
  assert.equal(state.panel, null);
  assert.equal(state.focusArea, 5);
  state.language = 'en';
  key('f6');
  assert.equal(state.panel.title, 'Commands');
  state.telemetry = { conversationId: 'other' };
  assert.equal(commands.active(), false);
});

test('duplicate requests across sessions, repeated blocks and foreign directories', async t => {
  const ctx = fixture(t);
  writeFileSync(ctx.telemetry.transcriptPath, turnRecords(1));
  writeFileSync(join(ctx.cwd, 'fork.jsonl'), turnRecords(1) + turnRecords(2));
  writeFileSync(join(ctx.cwd, 'foreign.jsonl'), JSON.stringify({
    type: 'assistant', cwd: join(ctx.cwd, 'other'), message: { id: 'third', usage: { input_tokens: 100 } },
  }));
  const totals = await projectUsage(ctx);
  assert.equal(totals.sessions, 2);
  assert.equal(totals.input, 6);
  assert.equal(totals.output, 10);
  assert.equal(totals.usd, null);
  assert.equal(totals.coverage.usd, 0);
});

test('export excludes Hook input and environment, diff only on request, handles unsupported files', async t => {
  const ctx = fixture(t);
  const rows = [turnRecords(1).replace('file.txt', 'demo.bin'),
    turnRecords(2).replace('v1', 'x'.repeat(66000)),
    turnRecords(3).replace('"type":"user","message"', '"type":"user","toolUseResult":{"concurrent":true},"message"')];
  writeFileSync(ctx.telemetry.transcriptPath, rows.join(''));
  const turns = await readSession(ctx, 'demo');
  assert.deepEqual(turns.map(turn => turn.changes[0].reason), ['binary', 'large', 'external']);
  turns[0].prompt = 'export DEMO_KEY=secret-value\nBearer demo-credential';
  turns[0].hook_input = 'private payload';
  const file = exportPath(ctx, 'demo');
  await exportMarkdown(file, turns, { body: true });
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private payload|secret-value|demo-credential|~~~diff/);
});


test('status line persists native cumulative counters while preserving a real zero price', async t => {
  const ctx = fixture(t);
  const bin = fileURLToPath(new URL('../bin/better-claudecode-cli.mjs', import.meta.url));
  writeFileSync(ctx.telemetry.transcriptPath, turnRecords(1));
  for (const total of [5, 10, 10]) {
    const payload = { cwd: ctx.cwd, session_id: 'demo', cost: { total_cost_usd: 0 },
      context_window: { total_input_tokens: total }, transcript_path: ctx.telemetry.transcriptPath };
    const result = spawnSync(process.execPath, [bin, 'statusline', '--silent'], {
      env: { ...ctx.env, HOME: ctx.cwd, BCC_RUNTIME_DIR: join(ctx.cwd, 'runtime') },
      input: JSON.stringify(payload), encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  }
  const usage = await projectUsage(ctx);
  assert.equal(usage.input, 10);
  assert.equal(usage.usd, 0);
  assert.equal(usage.coverage.usd, 1);
  assert.equal(usage.partial.usd, false);
});

test('failed layout save keeps the preview and removes temporary files', t => {
  const ctx = fixture(t);
  mkdirSync(join(ctx.cwd, 'config.json'));
  const state = { projectDir: ctx.cwd, language: 'en', rightPercent: 37, topPercent: 45 };
  const commands = createCommands({ state, env: ctx.env, framed: true,
    draw: () => commandFrame(state.panel, 80, 24, theme) });
  commands.open('layout');
  commands.handle({ name: 'right' });
  for (let i = 0; i < 3; i++) commands.handle({ name: 'down' });
  commands.handle({ name: 'enter' });
  assert.equal(state.panel.error, 'Save failed');
  assert.equal(state.panel.right, 38);
  assert.equal(state.rightPercent, 37);
  assert.deepEqual(readdirSync(ctx.cwd), ['config.json']);
  commands.close();
});
