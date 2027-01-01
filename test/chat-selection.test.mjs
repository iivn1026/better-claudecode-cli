import test from 'node:test';
import assert from 'node:assert/strict';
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
