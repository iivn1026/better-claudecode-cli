import { clusters, cellWidth, stripAnsi, truncateWidth } from '../../core/text.mjs';
import { shellText } from '../../data/shell-tasks.mjs';

export function nativeTaskPanel(lines) {
  const footer = lines.map(stripAnsi).filter(line => line.trim()).slice(-5).join(' ');
  return /(?:← to go back|x to stop|enter to view|enter to select).*(?:esc to close|esc to go back|esc to cancel)/i.test(footer)
    && lines.some(line => /^(?:background tasks|status:|runtime:|shells?\b)/i.test(stripAnsi(line).trim()));
}

export function shellDetail(view, width, height, theme, en) {
  const { task, output } = view;
  const seconds = Math.max(0, Math.floor((Date.now() - task.started) / 1000));
  const time = Number.isFinite(seconds) ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : '--';
  const lines = [
    theme.titleActive(truncateWidth(task.name || task.id, width)),
    theme.muted('Shell · ' + task.id),
    theme.ok((en ? 'Status: running   Runtime: ' : '状态：运行中   耗时：') + time),
  ];
  function wrap(text) {
    for (const part of text.split('\n')) {
      let row = '';
      let used = 0;
      for (const char of clusters(part)) {
        const size = cellWidth(char);
        if (used + size > width) {
          lines.push(theme.text(row));
          row = '';
          used = 0;
        }
        row += char;
        used += size;
      }
      lines.push(theme.text(row));
    }
  }
  lines.push(theme.muted(en ? 'Command' : '命令'));
  wrap(task.command || '—');
  lines.push(theme.muted(en ? 'Output' : '输出'));
  wrap(output || (en ? 'No output yet' : '暂无输出'));
  view.maxScroll = Math.max(0, lines.length - height + 1);
  const start = Math.min(view.scroll, view.maxScroll);
  const body = lines.slice(start, start + height - 1);
  body.push(theme.muted(truncateWidth(en ? '↑↓ Scroll · Esc Back · M Manage' : '↑↓ 滚动 · Esc 返回 · M 管理', width)));
  return body;
}

export function nativeTaskLines(lines, height) {
  const clean = lines.map(shellText);
  while (clean.length && !clean.at(-1).trim()) clean.pop();
  const start = clean.findLastIndex(line => /^─{10,}$/.test(line.trim()));
  if (start >= 0) clean.splice(0, start + 1);
  if (clean.length <= height) return clean;
  const selected = clean.findIndex(line => /^\s*❯/.test(line));
  const first = Math.max(0, Math.min(selected, clean.length - height));
  return [...clean.slice(first, first + height - 1), clean.at(-1)];
}
