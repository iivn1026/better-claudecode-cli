import { nativeTaskLines, shellDetail } from './panes/shell-detail.mjs';
import { promptRows } from '../data/chat-turns.mjs';
import { renderTurnFiles } from './panes/turn-files.mjs';
import { displayWidth, truncateWidth } from '../core/text.mjs';
import { buildKeybindingHint, buildMetricsRow, buildQuotaCountdownRow } from '../statusline/index.mjs';
import { splitNativeClaudeScreen } from '../backends/tmux-frame.mjs';
import { buildCardLines, formatCompactTabs } from './renderer.mjs';
import { renderFilesPane } from './panes/area4-files.mjs';
import { renderGitPane } from './panes/area4-git.mjs';
import { renderBookmarksPane } from './panes/area4-bookmarks.mjs';
import { renderScriptsPane } from './panes/area4-scripts.mjs';
import { renderSessionTab, sessionTabs, activitySummary, effortLabel } from './panes/area5-session.mjs';
import { renderSettingsCard } from './panes/settings-modal.mjs';

const AREA4_TABS = ['目录', 'Git', '书签', '脚本', '产出物'];

/**
 * The prompt grows into the chat area while the status card stays anchored.
 */
export function computeFramedLayout(cols, rows, {
  sidebarCollapsed = false,
  rightPercent = 40,
  topPercent = 52,
  inputContentRows = 1,
  workflowRows = 0,
  showResetRow = true,
  showKeyHintRow = true,
} = {}) {
  const safeCols = Math.max(60, Math.floor(cols || 120));
  const safeRows = Math.max(20, Math.floor(rows || 32));
  const hGap = sidebarCollapsed ? 0 : (safeCols >= 84 ? 2 : 1);
  const rightW = sidebarCollapsed ? 0 : Math.min(safeCols - hGap - 36, Math.max(28, Math.round((safeCols - hGap) * (rightPercent / 100))));
  const leftW = sidebarCollapsed ? safeCols : Math.max(36, safeCols - rightW - hGap);

  const box3ContentRows = 1 + workflowRows + (showResetRow ? 1 : 0) + (showKeyHintRow ? 1 : 0);
  const box3H = box3ContentRows + 2;
  const maxInputInner = Math.max(1, safeRows - box3H - 8);
  const box2InnerH = Math.max(1, Math.min(maxInputInner, inputContentRows || 1));
  const box2H = box2InnerH + 2;
  const box1H = Math.max(6, safeRows - box2H - box3H);
  const totalH = box1H + box2H + box3H;

  // Fixed PTY dimensions per terminal resize so toggling autocomplete dropdowns never thrashes native claude
  const ptyW = Math.max(24, leftW - 4);
  const ptyH = Math.max(10, totalH - box3H + workflowRows - 2);

  const rightUsable = totalH - 1;
  const box4H = Math.max(6, Math.min(rightUsable - 6, Math.floor(rightUsable * topPercent / 100)));
  const box5H = Math.max(6, rightUsable - box4H);

  return {
    cols: safeCols,
    rows: totalH,
    sidebarCollapsed,
    hGap,
    leftW,
    rightW,
    box1H,
    box2H,
    box3H,
    box4H,
    box5H,
    box1InnerW: Math.max(12, leftW - 4),
    box1InnerH: Math.max(4, box1H - 2),
    box2InnerW: Math.max(12, leftW - 4),
    box2InnerH,
    box3InnerW: Math.max(12, leftW - 4),
    box4InnerW: Math.max(10, rightW - 4),
    box4InnerH: Math.max(3, box4H - 2),
    box5InnerW: Math.max(10, rightW - 4),
    box5InnerH: Math.max(3, box5H - 2),
    ptyW,
    ptyH,
  };
}

export function showProviderRow(state) {
  return !state.telemetry?.relay && state.showResetRow !== false;
}

export function renderFramedNative(state, cols, rows, theme) {
  const cursor = state.nativeCursor || { x: 0, y: 0, visible: true };
  const split = state.taskPanel || splitNativeClaudeScreen(state.capturedLines || [], cursor);
  const selectable = !state.showSettings && !split.overlay;
  const workflowRows = (split.workflowRows || []).slice(0, 3);
  const inputContentRows = split.overlay ? 1 : Math.max(1, split.inputLines.length);
  const showResetRow = showProviderRow(state);
  const showKeyHintRow = state.showKeyHintRow !== false;
  const borderStyle = state.borderStyle || 'rounded';
  const L = computeFramedLayout(cols, rows, {
    sidebarCollapsed: Boolean(state.sidebarCollapsed),
    rightPercent: state.rightPercent || 40,
    topPercent: state.topPercent,
    inputContentRows,
    workflowRows: workflowRows.length,
    showResetRow,
    showKeyHintRow,
  });

  const maximized = state.showSettings ? null : state.maximized;
  if (maximized === 4 || maximized === 5) {
    L.rightW = cols;
    L.box4InnerW = L.box5InnerW = cols - 4;
    L.box4H = L.box5H = rows;
    L.box4InnerH = L.box5InnerH = rows - 2;
  }
  const en = state.language === 'en';
  const f4 = !state.showSettings && !L.sidebarCollapsed && state.focusArea === 4;
  const f5 = !state.showSettings && !L.sidebarCollapsed && state.focusArea === 5;
  const childState = { ...state, shellCount: split.shellCount, nativeEffort: split.effort, framed: true, paneFocused: f4 || f5, activeArea: f5 ? 5 : 4 };

  // Global border unification:
  // - Focus on 4 -> ONLY Box 4 highlights; 1/2/3/5 use borderUnified.
  // - Focus on 5 -> ONLY Box 5 highlights; 1/2/3/4 use borderUnified.
  // - Focus on 2 -> ALL FIVE BOXES use borderUnified!
  const bUnified = theme.borderUnified;
  const b4 = f4 ? theme.borderActive : bUnified;
  const b5 = f5 ? theme.borderActive : bUnified;

  const modelLabel = state.telemetry?.model || 'Claude Code';
  let leftTop;
  let cursorPos = { row: 1, col: 1, visible: false };

  if (state.showSettings) {
    const mergedH = L.box1H + L.box2H;
    const settingsLines = renderSettingsCard(
      { ...state, sidebarWidthPercent: state.rightPercent || 40 },
      L.box1InnerW,
      mergedH - 2,
      theme
    );
    leftTop = buildCardLines({
      width: L.leftW,
      height: mergedH,
      title: '',
      rightMeta: '',
      lines: settingsLines,
      borderFn: theme.borderActive,
      borderStyle,
      marginLeft: 0,
    });
  } else if (split.overlay) {
    const mergedH = L.box1H + L.box2H;
    const mergedInnerH = mergedH - 2;
    const visible = split.fullLines.slice(0, mergedInnerH);
    leftTop = buildCardLines({
      width: L.leftW,
      height: mergedH,
      title: '',
      rightMeta: '',
      lines: visible,
      borderFn: bUnified,
      borderStyle,
      marginLeft: 0,
    });
    if (!state.taskPanel && state.focusArea === 2 && split.cursor.visible) {
      cursorPos = {
        row: 2 + Math.max(0, Math.min(mergedInnerH - 1, split.cursor.y)),
        col: 3 + Math.max(0, Math.min(L.box1InnerW - 1, split.cursor.x)),
        visible: true,
      };
    }
  } else {
    const history = state.scrollback?.lines ? state.scrollback : null;
    const chat = history?.lines || split.chatLines;
    const total = Math.max(state.turnIndex?.turns.length || 0, state.activity?.turns || 0,
      history?.targets?.length || 0, state.turnIndex?.turns.length ? 0 : promptRows(split.chatLines).length);
    const current = history?.selected;
    const count = current == null ? total : `${current + 1}/${total}`;
    const title = en ? `${total === 1 ? 'Turn' : 'Turns'} ${count}`
      : current == null ? `${total} 轮` : `第 ${count} 轮`;
    const end = history?.top != null ? history.top + L.box1InnerH : chat.length - (history?.offset || 0);
    const chatSlice = chat.slice(Math.max(0, end - L.box1InnerH), end);
    let body = chatSlice;
    if (state.taskPanel) body = nativeTaskLines(state.capturedLines, L.box1InnerH);
    else if (state.shellView) body = shellDetail(state.shellView, L.box1InnerW, L.box1InnerH, theme, en);
    const box1 = buildCardLines({
      width: L.leftW,
      height: L.box1H,
      title,
      rightMeta: state.shellView || state.taskPanel ? (en ? 'Background' : '后台任务') : history?.offset ? '↑ ' + history.offset : '',
      bottomRight: state.copyNotice,
      lines: body,
      borderFn: bUnified,
      borderStyle,
      marginLeft: 0,
    });

    const inputStart = split.cursor.area === 2 ? Math.max(0, split.cursor.y + 1 - L.box2InnerH) : 0;
    const inputSlice = split.inputLines.slice(inputStart, inputStart + L.box2InnerH);
    const interruptHint = split.interruptible ? (en ? 'Esc to interrupt' : 'Esc 打断') : '';
    const box2 = buildCardLines({
      width: L.leftW,
      height: L.box2H,
      title: interruptHint ? truncateWidth(split.promptTitle, L.leftW - displayWidth(interruptHint) - 8) : split.promptTitle,
      rightMeta: interruptHint && theme.muted(interruptHint),
      lines: inputSlice,
      borderFn: bUnified,
      borderStyle,
      marginLeft: 0,
    });

    leftTop = [...box1, ...box2];

    if (!state.taskPanel && state.focusArea === 2 && split.cursor.visible) {
      if (split.cursor.area === 1) {
        const offset = Math.max(0, split.chatLines.length - L.box1InnerH);
        const mappedY = split.cursor.y - offset;
        cursorPos = {
          row: 2 + Math.max(0, Math.min(L.box1InnerH - 1, mappedY)),
          col: 3 + Math.max(0, Math.min(L.box1InnerW - 1, split.cursor.x)),
          visible: true,
        };
      } else {
        const box2StartRow = L.box1H + 1; // 1-indexed screen row of box2 top border
        cursorPos = {
          row: box2StartRow + 1 + Math.max(0, Math.min(L.box2InnerH - 1, split.cursor.y - inputStart)),
          col: 3 + Math.max(0, Math.min(L.box2InnerW - 1, split.cursor.x)),
          visible: true,
        };
      }
    }
  }

  // Box 3: Metrics + dedicated reset countdown row + clear Chinese hints (no theme mention)
  const metricsRow = buildMetricsRow(
    { ...state.telemetry, model: modelLabel },
    { tps: state.telemetry?.tps ?? null, sessionCacheRate: state.telemetry?.sessionCacheRate ?? state.telemetry?.requestCacheRate ?? null },
    L.box3InnerW,
    theme,
    Date.now(),
    { includeQuotas: !showResetRow, language: state.language }
  );
  const box3Lines = [metricsRow, ...workflowRows];
  if (showResetRow) {
    box3Lines.push(buildQuotaCountdownRow(state.telemetry || { model: modelLabel, quotas: [] }, L.box3InnerW, theme, Date.now(), state.language));
  }
  if (showKeyHintRow) {
    box3Lines.push(buildKeybindingHint('framed', L.box3InnerW, theme, state.language));
  }
  const effort = effortLabel(childState);
  const statusLabels = [
    split.updateFailed && theme.warn('!'),
    split.mode && theme.warn(split.mode),
    effort && theme.accent(effort),
    split.goalTime && theme.accent('⚑ (' + split.goalTime + ')'),
    split.ultracode && theme.accent('Ultracode'),
  ];
  let statusTitle = statusLabels.filter(Boolean).join(' · ');
  if (split.goalTime && displayWidth(statusTitle) > L.leftW - 6) {
    statusTitle = statusTitle.replace('Bypass Permissions', 'Bypass').replaceAll(' · ', ' ');
  }
  const box3 = buildCardLines({
    width: L.leftW,
    height: L.box3H,
    title: statusTitle,
    rightMeta: [split.mode && 'Shift+Tab', (effort || split.ultracode) && '/effort'].filter(Boolean).join(' · '),
    lines: box3Lines,
    borderFn: bUnified,
    borderStyle,
    marginLeft: 0,
  });

  const leftCol = [...leftTop, ...box3];

  if (L.sidebarCollapsed) {
    return { lines: leftCol, cursorPos, layout: L, selectable };
  }

  // Box 4: Multifunction 1 ([目录][2][3][4])
  const paneHeight = L.box4InnerH - (state.cdPrompt || state.filterMode || (state.toast && !state.showSettings) ? 1 : 0);
  const tabs4 = formatCompactTabs(en ? ['Files', 'Git', 'Bookmarks', 'Scripts', 'Artifacts'] : AREA4_TABS, state.area4Tab, f4, theme);
  let body4;
  if (state.showHelp) {
    body4 = [
      theme.titleActive(en ? 'Shortcuts' : '快捷键'),
      theme.keycap('F6') + (en ? ' Commands' : ' 命令面板'),
      theme.keycap('F3') + '  1/2 → 4 → 5 → 1/2',
      theme.keycap('←→') + (en ? ' Tabs' : ' 切换标签页'),
      theme.keycap('↑↓') + (en ? ' Move' : ' 移动光标'),
      theme.keycap('Ctrl+G') + (en ? ' Dir' : ' 目录'),
      theme.keycap('Shift+←→') + (en ? ' Fold / expand' : ' 收起 / 展开'),
      theme.keycap('Alt+i') + (en ? ' Insert @path' : ' 插入 @path'),
      theme.keycap('Alt+/') + (en ? ' Filter' : ' 过滤目录'),
      theme.keycap('Esc') + (en ? ' Chat' : ' 返回对话'),
    ];
  } else if (state.area4Tab === 0) body4 = renderFilesPane(childState, L.box4InnerW, paneHeight, theme);
  else if (state.area4Tab === 1) body4 = renderGitPane(childState, L.box4InnerW, paneHeight, theme);
  else if (state.area4Tab === 2) body4 = renderBookmarksPane(childState, L.box4InnerW, paneHeight, theme);
  else if (state.area4Tab === 4) body4 = renderTurnFiles(childState, L.box4InnerW, paneHeight, theme, 4);
  else body4 = renderScriptsPane(childState, L.box4InnerW, paneHeight, theme);

  if (state.cdPrompt) {
    const promptLine = en ? '[1]New [2]Add [3]Browse' : '[1]新建 [2]添加 [3]浏览';
    const trimmed = body4.slice(0, Math.max(0, L.box4InnerH - 1));
    while (trimmed.length < Math.max(0, L.box4InnerH - 1)) trimmed.push('');
    trimmed.push(truncateWidth(promptLine, L.box4InnerW));
    body4 = trimmed;
  } else if (state.filterMode) {
    const filterLine = `${theme.accent(en ? 'Filter /' : '过滤 /')}${theme.text(state.filterInput + '▏')}`;
    const trimmed = body4.slice(0, Math.max(0, L.box4InnerH - 1));
    while (trimmed.length < Math.max(0, L.box4InnerH - 1)) trimmed.push('');
    trimmed.push(truncateWidth(filterLine, L.box4InnerW));
    body4 = trimmed;
  }

  if (state.toast && !state.cdPrompt && !state.filterMode && !state.showSettings) {
    body4 = body4.slice(0, L.box4InnerH - 1);
    body4.push(theme.accent(truncateWidth(state.toast, L.box4InnerW)));
  }

  const box4 = buildCardLines({
    width: L.rightW,
    height: L.box4H,
    title: tabs4,
    rightMeta: f4 ? '●' : '',
    lines: body4,
    borderFn: b4,
    titleFn: s => s,
    borderStyle,
    marginLeft: 0,
  });

  const agentsLit = state.activity?.running || state.activity?.workflowActive || workflowRows.length;
  const tabs5 = sessionTabs(childState, L.rightW, f5, theme, agentsLit);
  const body5 = renderSessionTab(childState, L.box5InnerW, L.box5InnerH, theme);

  const box5 = buildCardLines({
    width: L.rightW,
    height: L.box5H,
    title: tabs5,
    rightMeta: activitySummary(childState) || (f5 ? '●' : ''),
    lines: body5,
    borderFn: b5,
    titleFn: s => s,
    borderStyle,
    marginLeft: 0,
  });

  if (maximized === 4 || maximized === 5) {
    return { lines: maximized === 4 ? box4 : box5, layout: L, cursorPos: { visible: false }, selectable: false };
  }
  const rightCol = [...box4, ' '.repeat(L.rightW), ...box5];
  const gap = ' '.repeat(L.hGap);
  const out = [];
  for (let i = 0; i < Math.max(leftCol.length, rightCol.length); i++) {
    out.push((leftCol[i] ?? ' '.repeat(L.leftW)) + gap + (rightCol[i] ?? ' '.repeat(L.rightW)));
  }

  return { lines: out, cursorPos, layout: L, selectable };
}
