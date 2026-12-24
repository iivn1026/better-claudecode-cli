import { relative } from 'node:path';
import { cleanInlineText, displayWidth, padRightWidth, truncateWidth } from '../../core/text.mjs';
import { visibleRows } from '../renderer.mjs';

export function renderTurnFiles(state, width, height, theme, area) {
  const en = state.language === 'en';
  const outputs = area === 4;
  const list = (outputs ? state.activity?.artifacts : state.activity?.changes) || [];
  const header = outputs ? (en ? 'Enter to open' : '回车打开') : (en ? 'This turn' : '本轮改动');
  const lines = [theme.muted(header + ' (' + list.length + ')')];
  const cursor = outputs ? state.cursor : state.cursor5;
  const actions = en ? { add: 'New', edit: 'Edit', delete: 'Del' } : { add: '新增', edit: '修改', delete: '删除' };
  for (const [index, item] of visibleRows(list, height - 1, cursor)) {
    const path = outputs ? item : item.path;
    const name = cleanInlineText(relative(state.projectDir, path), 4096);
    const prefix = outputs ? '· ' : actions[item.action] + ' ';
    const room = width - displayWidth(prefix);
    let shown = name;
    if (displayWidth(name) > room) {
      const tail = Array.from(name).reverse().join('');
      shown = Array.from(truncateWidth(tail, room)).reverse().join('');
    }
    const line = prefix + shown;
    if (index === cursor && state.paneFocused && state.activeArea === area) {
      lines.push(theme.highlightBg(padRightWidth(line, width)));
    } else lines.push(theme.text(line));
  }
  return lines;
}
