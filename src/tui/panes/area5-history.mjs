import { visibleRows } from '../renderer.mjs';
import { displayWidth, padRightWidth, truncateWidth } from '../../core/text.mjs';
import { relativeTimeShort } from '../../data/history.mjs';

export function renderHistoryPane(state, width, height, theme) {
  const en = state.language === 'en';
  const list = state.history || [];
  const lines = [theme.muted(en ? `History (${list.length}) · F2 Search` : `历史会话 (${list.length}) · F2 搜索`)];
  const bodyH = Math.max(1, height - 1);

  if (list.length === 0) {
    if (state.historyLoading) lines.push(theme.muted(en ? 'Loading…' : '读取中…'));
    else if (state.historyError) lines.push(theme.warn(en ? 'Session list unavailable' : '读取会话失败'));
    else lines.push(theme.muted(en ? '  No conversations found' : '  未找到历史会话'));
    return lines;
  }

  visibleRows(list, bodyH, state.cursor5).forEach(([idx, h]) => {
    const title = (h.favorite ? '★ ' : '') + (h.available === false ? '× ' : '') + h.title;
    const ago = h.modifiedAt ? relativeTimeShort(h.modifiedAt) : '';
    const meta = [h.workspaceName, ago].filter(Boolean).join('·');
    const rightSpace = meta ? displayWidth(meta) + 1 : 0;
    const titleW = Math.max(6, width - rightSpace);
    const raw = `${truncateWidth(title, titleW)}${meta ? ' ' + meta : ''}`;
    if (idx === state.cursor5 && state.paneFocused && state.activeArea === 5) {
      lines.push(theme.highlightBg(padRightWidth(truncateWidth(raw, width), width)));
    } else {
      lines.push(`${theme.text(truncateWidth(title, titleW))}${meta ? ' ' + theme.muted(truncateWidth(meta, Math.max(2, rightSpace))) : ''}`);
    }
  });

  return lines;
}
