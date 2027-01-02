import { StringDecoder } from 'node:string_decoder';
import { cleanInlineText, truncateWidth, clusters, cellWidth } from '../core/text.mjs';
import { buildCardLines, visibleRows } from './renderer.mjs';
import { saveConfig } from '../core/config.mjs';
import {
  diffExports, removeDiffExport, exportMarkdown, exportPath, historyOrder,
  projectHistory, projectUsage, readSession, searchSessions, toggleFavorite,
} from '../data/session-review.mjs';

const commands = [
  ['history', '搜索历史会话', 'Search history'],
  ['favorites', '收藏会话', 'Favorites'],
  ['changes', '轮次改动', 'Turn changes'],
  ['agents', '子代理', 'Agents'],
  ['usage', '项目用量与费用', 'Project usage and cost'],
  ['export', '导出 Markdown', 'Export Markdown'],
  ['cleanup', '清理本会话差异导出', 'Remove session diff exports'],
  ['files', '文件', 'Files'],
  ['artifacts', '产出物', 'Artifacts'],
  ['git', 'Git 状态', 'Git status'],
  ['layout', '布局', 'Layout'],
  ['maximize', '最大化或还原当前面板', 'Maximize or restore'],
  ['theme', '切换主题', 'Cycle theme'],
];

function wrap(text, width) {
  const lines = [];
  let line = '';
  let used = 0;
  for (const char of text) {
    const size = cellWidth(char);
    if (used + size > width) {
      lines.push(line);
      line = '';
      used = 0;
    }
    line += char;
    used += size;
  }
  return [...lines, line];
}

function usageLines(data, en) {
  const rows = [en ? 'Local sessions' : '本地会话', `${data.sessions} · ${en ? 'Skipped' : '已跳过'} ${data.skipped}`];
  for (const [key, zh, label] of [
    ['input', '输入', 'Input'], ['cacheRead', '缓存读', 'Cache read'], ['cacheWrite', '缓存写', 'Cache write'],
    ['output', '输出', 'Output'], ['usd', '费用 USD', 'Cost USD'],
  ]) {
    const value = data[key] ?? (en ? 'Unknown' : '未知');
    const partial = data.partial[key] ? (en ? ' partial' : ' 部分') : '';
    rows.push(`${en ? label : zh}  ${value}  (${data.coverage[key]}/${data.sessions}${partial})`);
  }
  rows.push(en ? 'Coverage: sessions with data / read' : '覆盖：有记录会话 / 已读会话');
  return rows;
}

export function commandFrame(panel, width, height, theme) {
  const { en, mode } = panel;
  const lines = [];
  if (width < 12 || height < 5) return [truncateWidth(panel.title, width)];
  const inner = width - 4;
  let labels = [];
  let hint = '↑↓ · Enter · Esc';
  if (mode === 'commands' || mode === 'history' || mode === 'favorites') {
    lines.push(theme.accent(truncateWidth('❯ ' + panel.query + '▏', inner)));
    const start = Math.max(0, panel.cursor - Math.max(0, height - 6));
    panel.start = start;
    labels = panel.rows.slice(start, start + height).map(row => mode === 'commands' ? row[en ? 2 : 1]
      : (row.favorite ? '★ ' : '  ') + (row.available ? '' : (en ? '[missing] ' : '[缺失] ')) + row.title);
    if (mode !== 'commands') hint = en ? 'Tab ★ · Enter Resume · Esc' : 'Tab 收藏 · Enter 恢复 · Esc';
  } else if (mode === 'cleanup') {
    labels = panel.rows.map(item => item.title);
    if (panel.confirm) lines.push(theme.warn(en ? 'Enter again to delete' : '再次回车确认删除'));
    hint = en ? '↑↓ · Enter Delete · Esc' : '↑↓ · 回车删除 · Esc';
  } else if (mode === 'layout') {
    const { right, top } = panel;
    labels = [`${en ? 'Sidebar' : '右栏宽度'}  ${right}%`, `${en ? 'Upper panel' : '上栏高度'}  ${top}%`,
      en ? 'Reset' : '重置', en ? 'Save' : '保存'];
    const w = Math.round(24 * right / 100);
    for (let i = 0; i < 7; i++) lines.push(theme.muted('░'.repeat(24 - w) + (i < Math.round(7 * top / 100) ? '▓' : '▒').repeat(w)));
    hint = '↑↓ · ←→ · Enter · Esc';
  } else if (mode === 'export' && panel.path) {
    lines.push(...wrap(panel.path, inner).slice(-Math.max(1, height - 9)));
    labels = [
      panel.all ? (en ? 'Session' : '整个会话') : (en ? 'Selected turn' : '所选轮次'),
      (panel.body ? '[x] ' : '[ ] ') + (en ? 'Messages' : '对话正文'),
      (panel.diff ? '[x] ' : '[ ] ') + (en ? 'Diff' : '差异正文'),
      en ? 'Write file' : '写入文件',
    ];
  } else if (panel.lines) {
    if (panel.wrapWidth !== inner || panel.source !== panel.lines) {
      panel.source = panel.lines;
      panel.wrapWidth = inner;
      panel.wrapped = panel.lines.flatMap(line => wrap(line, inner));
    }
    const rows = panel.wrapped;
    panel.limit = Math.max(0, rows.length - height + 3);
    panel.cursor = Math.min(panel.cursor, panel.limit);
    lines.push(...rows.slice(panel.cursor, panel.cursor + height - 3));
    hint = '↑↓ · Esc';
  }
  const start = panel.start || 0;
  panel.length = panel.rows.length || labels.length;
  if (panel.loading) lines.push(theme.muted(en ? 'Loading…' : '读取中…'));
  if (panel.error) lines.push(theme.warn(panel.error));
  if (!labels.length && !lines.slice(1).length && !panel.loading && !panel.error && !panel.lines) {
    lines.push(theme.muted(en ? 'No results' : '暂无结果'));
  }
  for (const [i, label] of visibleRows(labels, Math.max(0, height - 3 - lines.length), panel.cursor - start)) {
    const value = truncateWidth(cleanInlineText(label, 500), inner - 2);
    lines.push(i + start === panel.cursor ? theme.highlightBg('› ' + value) : theme.text('  ' + value));
  }
  while (lines.length < height - 3) lines.push('');
  lines.push(theme.muted(hint));
  return buildCardLines({ width, height, title: panel.title, lines, marginLeft: 0, borderFn: theme.borderActive });
}

export function createCommands({ state, env, draw, demo, framed, activate, resume }) {
  let job;
  let debounce;
  let decoder;
  const context = () => ({ cwd: state.projectDir, telemetry: state.telemetry, env });
  function cancel() {
    clearTimeout(debounce);
    job?.abort();
    job = null;
  }
  function close() {
    cancel();
    state.panel = null;
  }
  function run(panel, task) {
    cancel();
    job = new AbortController();
    const { signal } = job;
    panel.loading = true;
    panel.retry = null;
    panel.error = '';
    draw();
    task({ ...context(), signal }).catch(error => {
      if (signal.aborted) return;
      if (error.code === 'EFBIG') {
        panel.error = panel.en ? 'Session exceeds 16 MiB' : '会话正文超过 16 MiB';
        return;
      }
      panel.error = error.code === 'EEXIST' ? (panel.en ? 'File exists' : '文件已存在') :
        (panel.en ? 'Unavailable · Enter to retry' : '读取或写入失败 · 回车重试');
      if (error.code === 'EEXIST' && panel.mode === 'export') {
        panel.path = exportPath(context(), panel.id);
        if (panel.diff) panel.path = panel.path.replace(/\.md$/, '.diff.md');
      }
      panel.retry = () => run(panel, task);
    }).finally(() => {
      if (signal.aborted) return;
      panel.loading = false;
      draw();
    });
  }
  function filter(panel) {
    panel.cursor = 0;
    if (panel.mode === 'commands') {
      panel.rows = commands.filter(row => (framed || !['layout', 'maximize'].includes(row[0])) &&
        row.join(' ').toLowerCase().includes(panel.query.toLowerCase()));
    } else {
      cancel();
      panel.error = '';
      panel.retry = null;
      panel.rows = [];
      panel.loading = true;
      debounce = setTimeout(() => run(panel, async ctx => {
        const all = panel.items || (demo ? [] : await projectHistory(ctx));
        ctx.signal.throwIfAborted();
        panel.items = all;
        const items = panel.mode === 'favorites' ? all.filter(item => item.favorite) : all;
        const results = await searchSessions(ctx, items, panel.query, rows => {
          if (!ctx.signal.aborted) { panel.rows = rows; draw(); }
        });
        if (!ctx.signal.aborted) panel.rows = results;
      }), 100);
    }
    draw();
  }
  function open(mode = 'commands', lines) {
    close();
    decoder = new StringDecoder('utf8');
    const en = state.language === 'en';
    const title = commands.find(row => row[0] === mode)?.[en ? 2 : 1] ||
      (mode === 'commands' ? (en ? 'Commands' : '命令面板') : 'Diff');
    const panel = state.panel = { mode, en, title, query: '', cursor: 0, rows: [], lines,
      cwd: state.projectDir, id: state.telemetry?.conversationId };
    if (['history', 'favorites', 'commands'].includes(mode)) return filter(panel);
    if (mode === 'cleanup') {
      run(panel, async ctx => {
        panel.rows = demo ? [] : await diffExports(ctx, panel.id);
      });
    } else if (mode === 'layout') {
      panel.right = state.rightPercent;
      panel.top = state.topPercent;
    } else if (mode === 'usage') {
      run(panel, async ctx => {
        panel.lines = demo ? [en ? 'Demo' : '演示模式'] : usageLines(await projectUsage(ctx), en);
      });
    } else if (mode === 'export') {
      if (demo || !panel.id) panel.lines = [en ? 'No transcript' : '暂无会话记录'];
      else {
        try { panel.path = exportPath(context(), panel.id); }
        catch { panel.lines = [en ? 'Invalid session' : '无效会话']; }
        panel.all = true;
        panel.key = state.scrollback?.targets?.[state.scrollback.selected]?.key;
      }
    }
    draw();
  }
  function choose(panel) {
    const { mode, cursor, en } = panel;
    const row = panel.rows[cursor];
    if (panel.lines) return;
    if (mode === 'commands' && row) {
      const cmd = row[0];
      if (['history', 'favorites', 'layout', 'usage', 'export', 'cleanup'].includes(cmd)) return open(cmd);
      close();
      activate(cmd);
    } else if (mode === 'layout') {
      if (cursor === 2) { panel.right = 40; panel.top = 52; }
      if (cursor === 3) {
        try {
          if (!demo) saveConfig({ sidebarWidthPercent: panel.right, topPercent: panel.top }, env);
        } catch {
          panel.error = en ? 'Save failed' : '保存失败';
          return;
        }
        state.rightPercent = panel.right;
        state.topPercent = panel.top;
        close();
        activate('layout');
      }
    } else if (mode === 'cleanup' && row) {
      if (panel.confirm !== row.path) {
        panel.confirm = row.path;
        return;
      }
      run(panel, async ctx => {
        await removeDiffExport(ctx, panel.id, row.path);
        panel.confirm = null;
        panel.rows = panel.rows.filter(item => item !== row);
        panel.cursor = Math.max(0, panel.cursor - 1);
      });
    } else if (mode === 'export' && panel.path) {
      if (cursor < 3) {
        const field = ['all', 'body', 'diff'][cursor];
        panel[field] = !panel[field];
        if (field === 'diff') panel.path = panel.path.replace(/(?:\.diff)?\.md$/, panel.diff ? '.diff.md' : '.md');
      } else run(panel, async ctx => {
        const turns = await readSession(ctx, panel.id);
        const selected = panel.key ? turns.find(t => t.key === panel.key) : turns.at(-1);
        await exportMarkdown(panel.path, panel.all ? turns : [selected].filter(Boolean), { ...panel, signal: ctx.signal });
        panel.lines = [en ? 'Saved' : '已保存', panel.path];
        panel.path = null;
        panel.cursor = 0;
      });
    } else if (row) {
      close();
      resume(row);
    }
  }
  function liveDiff(item, fallback) {
    const id = state.telemetry?.conversationId;
    open('diff', fallback(item));
    const panel = state.panel;
    if (!id || demo) return;
    run(panel, async ctx => {
      const turns = await readSession(ctx, id);
      const match = turns.at(-1)?.changes.find(change => change.path === item.path);
      if (match && item.toolId && match.toolId === item.toolId) panel.lines = fallback(match);
    });
  }
  function handle(event) {
    const name = event.name;
    const panel = state.panel;
    if (!panel) {
      if (name !== 'f6') return false;
      open();
      return true;
    }
    if (name === 'esc' || name === 'f6' || name === 'ctrl_c') {
      close();
      draw();
      return true;
    }
    const text = event.type === 'paste' ? event.raw.subarray(6, -6).toString() :
      event.type === 'text' ? decoder.write(event.raw) : name?.length === 1 ? name : '';
    if (['commands', 'history', 'favorites'].includes(panel.mode) && (text || name === 'backspace' || name === 'ctrl_u')) {
      const value = name === 'ctrl_u' ? '' : name === 'backspace' ? clusters(panel.query).slice(0, -1).join('') : panel.query + text;
      panel.query = value.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200);
      filter(panel);
      return true;
    }
    if (name === 'up' || name === 'down' || event.type === 'wheel') {
      const delta = event.type === 'wheel' ? (event.button & 1 ? 3 : -3) : name === 'up' ? -1 : 1;
      panel.confirm = null;
      const max = panel.lines ? panel.limit : Math.max(0, panel.length - 1);
      panel.cursor = Math.max(0, Math.min(max || 0, panel.cursor + delta));
    } else if (!panel.loading && name === 'enter') {
      if (panel.error && panel.retry && panel.mode !== 'export') panel.retry();
      else choose(panel);
    } else if (!panel.loading && name === 'tab' && ['history', 'favorites'].includes(panel.mode) && panel.rows[panel.cursor]) {
      const item = panel.rows[panel.cursor];
      run(panel, async () => {
        await toggleFavorite(item, env);
        const entry = state.history?.find(row => row.id === item.id);
        if (entry) {
          const previous = state.history[state.cursor5];
          entry.favorite = item.favorite;
          state.history.sort(historyOrder);
          if (state.area5Tab === 1 && previous) state.cursor5 = state.history.indexOf(previous);
        }
        panel.items.sort(historyOrder);
        if (state.panel === panel) filter(panel);
      });
    } else if (panel.mode === 'layout' && ['left', 'right'].includes(name)) {
      const delta = name === 'left' ? -1 : 1;
      if (panel.cursor === 0) panel.right = Math.max(18, Math.min(55, panel.right + delta));
      if (panel.cursor === 1) panel.top = Math.max(30, Math.min(70, panel.top + delta));
    }
    draw();
    return true;
  }
  function active() {
    const panel = state.panel;
    if (panel && (panel.cwd !== state.projectDir || panel.id !== state.telemetry?.conversationId)) close();
    return Boolean(state.panel);
  }
  return { open, handle, close, active, liveDiff };
}
