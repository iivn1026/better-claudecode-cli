import test from 'node:test';
import assert from 'node:assert/strict';
import { renderFramedNative } from '../src/tui/framed-native.mjs';
import { getTheme } from '../src/core/themes.mjs';
import { displayWidth, stripAnsi } from '../src/core/text.mjs';
import { createFramedInput } from '../src/tui/input.mjs';
import { startSelection, selectChat } from '../src/tui/chat-selection.mjs';

test('left-button drag reports survive split reads, wheel and paste stay independent', () => {
  const events = [];
  const send = createFramedInput(event => events.push(event));
  send(Buffer.from('\x1b[<0;3;2M\x1b[<32;'));
  send(Buffer.from('7;2M\x1b[<0;7;2m\x1b[<64;5;6M\x1b[200~\x1b[<0;3;2M\x1b[201~'));
  assert.deepEqual(events.map(e => e.phase || e.type), ['down', 'drag', 'up', 'wheel', 'paste']);
  assert.deepEqual(events[1], { type: 'selection', phase: 'drag', x: 7, y: 2 });
});

test('selection respects grapheme boundaries, reverse drags, gutters and blank lines', () => {
  const lines = ['top', '│ \x1b[32mA中文🙂B\x1b[0m │ Files', '│          │ Git', '│   end    │ Status', 'bottom'];
  const layout = { leftW: 12, box1H: 5 };
  const start = (x, y) => startSelection(lines, layout, { x, y });
  assert.equal(selectChat(start(5, 2), { x: 8, y: 2 }).text, '中文🙂');
  assert.equal(selectChat(start(7, 4), { x: 4, y: 2 }).text, '中文🙂B\n\n  end');
  assert.equal(selectChat(start(3, 2), { x: 25, y: 7 }).text, 'A中文🙂B\n\n  end');
  assert.equal(selectChat(start(4, 2), { x: 4, y: 2 }).text, '');
  assert.equal(selectChat(start(3, 3), { x: 8, y: 3 }).text, '');
  for (const [x, y] of [[1, 2], [4, 1], [4, 5], [18, 2]]) assert.equal(start(x, y), null);
});

test('copy feedback changes only the lower right chat border', () => {
  const theme = getTheme('nord', true);
  const divider = '─'.repeat(40);
  const state = { capturedLines: ['chat', divider, '❯ draft', divider], area4Tab: 4, area5Tab: 3,
    projectDir: '.', scrollback: { lines: ['prior', 'chat'], offset: 1 } };
  for (const sidebarCollapsed of [true, false]) {
    state.sidebarCollapsed = sidebarCollapsed;
    const frame = copyNotice => renderFramedNative({ ...state, copyNotice }, 70, 30, theme);
    const { lines, layout } = frame('');
    const row = layout.box1H - 1;
    const shown = frame(theme.ok('已复制')).lines;
    assert.equal(displayWidth(shown[row]), displayWidth(lines[row]));
    assert.ok(stripAnsi(shown[row]).includes(' 已复制 ─╯'));
    shown[row] = lines[row];
    assert.deepEqual(shown, lines);
  }
});
