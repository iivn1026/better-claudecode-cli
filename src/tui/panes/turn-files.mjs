import { turnSummary } from '../review.mjs';
import { relative } from 'node:path';
import { cleanInlineText, displayWidth, padRightWidth, truncateWidth } from '../../core/text.mjs';
import { visibleRows } from '../renderer.mjs';

export function renderTurnFiles(state, width, height, theme, area) {
  const en = state.language === 'en';
  const outputs = area === 4;
  const review = !outputs && state.review;
  const list = review ? review.turn?.changes || [] : (outputs ? state.activity?.artifacts : state.activity?.changes) || [];
  const header = outputs ? (en ? 'Enter to open' : '回车打开') : (en ? 'This turn' : '本轮改动');
  const lines = [theme.muted(header + ' (' + list.length + ')')];
  if (review) {
    if (review.loading) return [theme.muted(en ? 'Loading…' : '读取中…')];
    if (review.error === 'EFBIG') return [theme.warn(en ? 'Session exceeds 16 MiB' : '会话正文超过 16 MiB')];
    if (review.error) return [theme.warn(en ? 'Read failed · Enter to retry' : '读取失败 · 回车重试')];
    if (!review.turn) return [theme.muted(en ? 'Turn not recorded' : '轮次未记录')];
    const summary = turnSummary(review.turn, en);
    lines[0] = theme.accent(summary.shift());
    const available = Math.max(0, height - (list.length ? 2 : 1));
    lines.push(...summary.slice(0, available).map(line => theme.text(truncateWidth(line, width))));
    if (!list.length && lines.length < height) lines.push(theme.muted(en ? 'No recorded edits' : '未记录改动'));
  }
  const cursor = outputs ? state.cursor : state.cursor5;
  const actions = en ? { add: 'New', edit: 'Edit', delete: 'Del' } : { add: '新增', edit: '修改', delete: '删除' };
  for (const [index, item] of visibleRows(list, height - lines.length, cursor)) {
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
