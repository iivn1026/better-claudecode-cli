import { commandFrame, createCommands } from './commands.mjs';
import { createReview, handleSessionKey } from './review.mjs';
import { serializeRefresh, scheduleRefresh } from './refresh.mjs';
import { shellRows, shellOutput } from '../data/shell-tasks.mjs';
import { nativeTaskPanel } from './panes/shell-detail.mjs';
import { createTurnNavigation } from './turn-navigation.mjs';
import { refreshTurns } from '../data/chat-turns.mjs';
import { refreshTimeline } from '../data/timeline.mjs';
import { openArtifact } from '../data/turn-files.mjs';
import { refreshClaudeHistory, usesRelay } from '../data/claude.mjs';
import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureDir, getRuntimeDir, readJsonSafe, writeJsonAtomic } from '../core/paths.mjs';
import { loadConfig, saveConfig } from '../core/config.mjs';
import { getTheme, colorAllowed, nextTheme } from '../core/themes.mjs';
import { stripAnsi, truncateWidth } from '../core/text.mjs';
import { normalizeStatusPayload, previewPayload, readTelemetry } from '../statusline/index.mjs';
import { FileTreeStore } from '../data/fs-tree.mjs';
import { refreshGit, previewGitFile, checkoutBranch } from '../data/git.mjs';
import { loadBookmarks, toggleBookmark, removeBookmark } from '../data/bookmarks.mjs';
import { discoverScripts, runScriptInline } from '../data/scripts.mjs';
import { conversationOwner } from '../data/history.mjs';
import { splitNativeClaudeScreen, TmuxNativeBridge } from '../backends/tmux-frame.mjs';
import { formatAddDirCommand, ScreenBuffer } from './renderer.mjs';
import { copyToClipboard } from '../backends/clipboard.mjs';
import { startSelection, selectChat } from './chat-selection.mjs';
import { createFramedInput } from './input.mjs';
import { sessionRows } from './panes/area5-session.mjs';
import { createTabStatus } from '../backends/iterm2.mjs';
import { refreshActivity } from '../data/activity.mjs';
import { SETTINGS_ITEMS, cycleSettingValue } from './panes/settings-modal.mjs';

import { computeFramedLayout, renderFramedNative, showProviderRow } from './framed-view.mjs';
export { computeFramedLayout, renderFramedNative };

import { createKeyDispatcher } from './framed-keys.mjs';
export { nativeWheel } from './framed-keys.mjs';

export async function runFramedNativeCli(opts = {}, env = process.env) {
  const {
    binPath,
    sessionId = randomUUID().slice(0, 8),
    cwd: initialCwd = process.cwd(),
    claudeArgs = [],
    demo = false,
    snapshot = false,
    noColor = false,
    width: snapWidth = null,
    height: snapHeight = null,
    focusArea = 2,
  } = opts;

  const cfg = loadConfig(env);
  const runtimeDir = getRuntimeDir(sessionId, env);
  if (!demo && !snapshot) ensureDir(runtimeDir);
  let themeName = cfg.theme;
  const useColor = colorAllowed(env, noColor);

  const state = {
    focusArea: [2, 4, 5].includes(focusArea) ? focusArea : 2,
    sidebarCollapsed: false,
    showSettings: false,
    settingsCursor: 0,
    theme: cfg.theme,
    borderStyle: cfg.borderStyle,
    showResetRow: cfg.showResetRow,
    showKeyHintRow: cfg.showKeyHintRow,
    cdMode: cfg.cdMode,
    showHiddenFiles: cfg.showHiddenFiles,
    rightPercent: cfg.sidebarWidthPercent,
    topPercent: cfg.topPercent,
    area4Tab: 0,
    area5Tab: 0,
    cursor: 0,
    cursor5: 0,
    scroll: 0,
    showHelp: false,
    cdPrompt: null,
    filterMode: false,
    filterInput: '',
    gitShowBranches: false,
    gitDiffText: '',
    scriptOutput: null,
    toast: '',
    capturedLines: [cfg.language === 'en' ? 'Starting Claude Code…' : '正在启动 Claude Code…'],
    nativeCursor: { x: 0, y: 0, visible: true },
    telemetry: null,
    history: [],
    tree: new FileTreeStore(resolve(initialCwd)),
    git: { files: [], branches: [], commits: [] },
    bookmarks: loadBookmarks(env),
    scripts: discoverScripts(resolve(initialCwd)),
  };
  state.language = cfg.language;
  state.sessionTabCount = 5;
  state.projectDir = resolve(initialCwd);
  state.historyTab = 1;
  state.settingsItems = SETTINGS_ITEMS;
  if (demo || snapshot) {
    state.capturedLines = ['Claude Code', '', '─'.repeat(42), '❯ ', '─'.repeat(42)];
    state.nativeCursor = { x: 2, y: 3, visible: true };
    if (demo) state.telemetry = normalizeStatusPayload(previewPayload());
  }
  if (state.showHiddenFiles && state.tree && !state.tree.showHidden) {
    state.tree.toggleHidden();
  }

  if (snapshot || (demo && !process.stdin.isTTY)) {
    const cols = Number(snapWidth) || process.stdout.columns || 120;
    const rows = Number(snapHeight) || process.stdout.rows || 30;
    const theme = getTheme(themeName, useColor);
    const { lines } = renderFramedNative(state, cols, rows, theme);
    process.stdout.write(lines.join('\n') + '\n');
    return;
  }

  let toastTimer = null;
  let copyTimer;
  const screen = new ScreenBuffer(process.stdout);
  const tabStatus = demo ? null : createTabStatus(env);

  const colsNow = () => process.stdout.columns || 120;
  const rowsNow = () => process.stdout.rows || 30;

  const initialRelay = !demo && usesRelay(env);
  if (initialRelay) state.telemetry = { relay: true };
  const narrow = () => colsNow() < 60 || rowsNow() < 20;
  const nativeLayout = () => narrow()
    ? { ptyW: Math.max(1, colsNow()), ptyH: Math.max(1, rowsNow()) }
    : computeFramedLayout(colsNow(), rowsNow(), {
        sidebarCollapsed: state.sidebarCollapsed,
        rightPercent: state.rightPercent,
        showResetRow: showProviderRow(state),
        showKeyHintRow: state.showKeyHintRow,
      });
  const initialLayout = nativeLayout();
  const bridge = demo ? null : new TmuxNativeBridge({
    binPath,
    sessionId,
    cwd: state.tree.rootDir,
    claudeArgs,
    width: initialLayout.ptyW,
    height: initialLayout.ptyH,
  });

  let layout = initialLayout;
  let selectable = false;
  let selection = null;
  let selectionTimer;
  const cancelSelection = () => {
    clearTimeout(selectionTimer);
    selection = null;
  };
  let hidden = false;
  let focusRevision = 0;
  const draw = () => {
    // Background terminal writes give iTerm2's activity spinner priority over the dot.
    if (hidden || selection) return;
    const theme = getTheme(themeName, useColor);
    if (narrow()) {
      selectable = false;
      const cursor = state.nativeCursor;
      const lines = state.capturedLines.slice(0, rowsNow()).map(line => truncateWidth(line, colsNow(), ''));
      screen.render(lines, { row: Math.min(rowsNow(), cursor.y + 1), col: Math.min(colsNow(), cursor.x + 1), visible: cursor.visible });
      return;
    }

    review.sync();
    if (commands.active()) {
      selectable = false;
      screen.render(commandFrame(state.panel, colsNow(), rowsNow(), theme), { visible: false });
      return;
    }
    const { lines, cursorPos, layout: renderedLayout, selectable: canSelect } = renderFramedNative(state, colsNow(), rowsNow(), theme);
    selectable = canSelect;
    layout = renderedLayout;
    screen.render(lines, cursorPos);
  };

  const showToast = (zh, en) => {
    const msg = state.language === 'en' ? en : zh;
    state.toast = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { state.toast = ''; draw(); }, 2200);
    draw();
  };

  const handleSelection = event => {
    if (event.phase === 'down') {
      cancelSelection();
      if (selectable) selection = startSelection(screen.prevLines, layout, event);
    }
    if (!selection) return;
    clearTimeout(selectionTimer);
    if (event.phase === 'up') {
      const { text } = selectChat(selection, event);
      cancelSelection();
      if (!text) return draw();
      const en = state.language === 'en';
      const theme = getTheme(themeName, useColor);
      state.copyNotice = copyToClipboard(text)
        ? theme.ok(en ? 'Copied' : '已复制')
        : theme.warn(en ? 'Clipboard unavailable' : '剪贴板不可用');
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        state.copyNotice = '';
        draw();
      }, 2200);
      draw();
      return;
    }
    if (event.phase === 'drag') {
      screen.render(selectChat(selection, event).lines, { visible: false });
    }
    // A release outside the window may never reach the terminal.
    selectionTimer = setTimeout(() => {
      cancelSelection();
      draw();
    }, 15000);
  };

  const { scrollChat, jumpTurn } = createTurnNavigation(state, bridge, () => layout, draw);

  const sendInput = bytes => {
    if (state.maximized === 4 || state.maximized === 5) restorePanel();
    if (state.savedPanel) state.savedPanel.scrollback = null;
    if (state.scrollback) {
      state.scrollback = null;
      draw();
    }
    if (demo) return showToast('离线演示，Ctrl+C 退出', 'Offline demo · Ctrl+C to exit');
    bridge.sendRawBytes(bytes);
  };

  const selectSessionTab = index => {
    state.area5Tab = (index + state.sessionTabCount) % state.sessionTabCount;
    state.cursor5 = 0;
    refreshTimeline(state);
    if (!demo) void refreshClaudeHistory(state, env).then(draw);
  };

  const sendControl = payload => {
    if (demo) return;
    state.scrollback = null;
    const ctrlPath = join(runtimeDir, 'control.json');
    const prev = readJsonSafe(ctrlPath, { seq: 0 });
    const seq = (prev?.seq || 0) + 1;
    writeJsonAtomic(ctrlPath, { ...payload, seq, at: Date.now() });
    state.scroll = 0;
  };

  let lastSyncedRunnerCwd = resolve(initialCwd);
  const refreshFast = () => {
    if (demo) return;
    const runner = readJsonSafe(join(runtimeDir, 'runner-state.json'), null);
    if (runner?.cwd) {
      const resolvedRunnerCwd = resolve(runner.cwd);
      // Only sync when claude's own cwd actually changes — never overwrite manual browsing (e.g. ↑ .. or c→3)!
      if (resolvedRunnerCwd !== lastSyncedRunnerCwd && existsSync(resolvedRunnerCwd)) {
        lastSyncedRunnerCwd = resolvedRunnerCwd;
        state.projectDir = resolvedRunnerCwd;
        state.history = [];
        state.cursor5 = 0;
        state.tree.setRoot(resolvedRunnerCwd);
        state.cursor = state.scroll = 0;
        void refreshGit(state);
        state.scripts = discoverScripts(state.tree.rootDir);
      }
    }
    const previous = showProviderRow(state);
    if (runner?.activityFile && state.runnerFile !== runner.activityFile) {
      state.runnerFile = runner.activityFile;
      const resize = state.sidebarCollapsed;
      state.savedPanel = null;
      state.maximized = null;
      state.sidebarCollapsed = false;
      state.folded = null;
      state.scrollback = null;
      state.historyJob?.abort();
      commands.close();
      if (resize) resizeNative();
    }
    refreshActivity(state, runtimeDir, runner);
    if (runner) tabStatus?.update(state.activity?.turnStatus ?? 'idle');
    state.telemetry = readTelemetry(runtimeDir);
    void refreshTurns(state);
    if (state.shellView) {
      if (state.turnIndex?.shells?.get(state.shellView.task.id) !== state.shellView.task) state.shellView = null;
      else state.shellView.output = shellOutput(state.shellView.task);
    }
    refreshTimeline(state);
    if (initialRelay) state.telemetry.relay = true;
    if (previous !== showProviderRow(state)) resizeNative();
    state.bookmarks = loadBookmarks(env);
  };

  const refreshHeavy = serializeRefresh(async () => {
    await refreshGit(state);
    state.scripts = discoverScripts(state.tree.rootDir);
    if (demo || exiting) return;
    await refreshClaudeHistory(state, env);
  });

  const manageShell = () => {
    const split = splitNativeClaudeScreen(state.capturedLines, state.nativeCursor);
    if (!split.shellCount || !bridge) return;
    if (stripAnsi(split.inputLines[0]).trim() !== '❯' || split.inputLines.length !== 1) {
      showToast('请先保存草稿，再进入原生任务管理', 'Save the draft before opening the native manager');
      return;
    }
    state.shellView = null;
    state.scrollback = null;
    state.focusArea = 2;
    if (split.tasksFocused) {
      bridge.sendRawBytes(Buffer.from('\r'));
    } else {
      // Wait for Claude to confirm footer selection before sending Enter.
      state.openTasksUntil = Date.now() + 1200;
      bridge.sendRawBytes(Buffer.from('\x1b[B'));
    }
    draw();
  };

  const syncNativeFrame = async () => {
    const frame = await bridge.captureFrame();
    if (!frame) return;
    if (frame.dead) {
      cleanupAndExit();
      return;
    }
    if (Array.isArray(frame.lines) && frame.lines.length > 0) {
      state.capturedLines = frame.lines;
      state.nativeCursor = frame.cursor;
      state.nativeMouse = frame.mouse;
      const split = splitNativeClaudeScreen(frame.lines, frame.cursor);
      if (split.overlay && state.lastPrompt?.shellCount && nativeTaskPanel(frame.lines)) {
        state.taskPanel = state.lastPrompt;
        state.openTasksUntil = 0;
      } else {
        state.taskPanel = null;
        if (!split.overlay) state.lastPrompt = split;
        state.shellCount = split.shellCount || 0;
        const tasks = shellRows(state);
        if (state.area5Tab === 0) state.cursor5 = Math.max(0, Math.min(state.cursor5, tasks.length - 1));
        if (state.shellView && !tasks.some(task => task.id === state.shellView.task.id)) state.shellView = null;
        if (state.openTasksUntil > Date.now() && split.tasksFocused && stripAnsi(split.inputLines[0]).trim() === '❯') {
          state.openTasksUntil = 0;
          bridge.sendRawBytes(Buffer.from('\r'));
        }
      }
      if (state.scrollback && ((frame.mouse && state.scrollback.offset != null) || split.overlay)) {
        state.scrollback = null;
      }
      draw();
    }
  };

  const resizeNative = () => {
    cancelSelection();
    const L = nativeLayout();
    bridge?.resize(L.ptyW, L.ptyH);
    draw();
    if (bridge) setTimeout(() => { void syncNativeFrame(); }, 60).unref();
  };

  let exiting = false;
  let stopRefresh;
  const cleanupAndExit = async () => {
    if (exiting) return;
    exiting = true;
    clearTimeout(copyTimer);
    commands.close();
    review.close();
    stopRefresh?.();
    cancelSelection();
    if (toastTimer) clearTimeout(toastTimer);
    try { bridge?.close(); } catch {}
    try { process.stdin.setRawMode(false); } catch {}
    process.stdin.pause();
    process.stdout.write('\x1b[?2004l\x1b[?1006l\x1b[?1002l');
    screen.leave();
    await tabStatus?.close();
    process.exit(0);
  };

  const selectedDirForCd = () => {
    if (state.area4Tab === 0) {
      const row = state.tree.rows[state.cursor];
      if (!row) return state.tree.rootDir;
      return row.isDir ? row.path : state.tree.rootDir;
    }
    if (state.area4Tab === 2) return state.bookmarks[state.cursor]?.path || null;
    return null;
  };

  const handleSettingsKey = k => {
    if (k === 'esc') {
      state.showSettings = false;
      state.focusArea = 2;
      draw();
      return;
    }
    if (k === 'up' || k === 'k') {
      state.settingsCursor = (state.settingsCursor - 1 + state.settingsItems.length) % state.settingsItems.length;
      draw();
      return;
    }
    if (k === 'down' || k === 'j') {
      state.settingsCursor = (state.settingsCursor + 1) % state.settingsItems.length;
      draw();
      return;
    }
    const delta = (k === 'left' || k === 'h') ? -1 : (k === 'right' || k === 'l' || k === 'enter' || k === ' ') ? 1 : 0;
    if (delta !== 0) {
      const item = state.settingsItems[state.settingsCursor];
      const currentCfg = {
        language: state.language,
        theme: themeName,
        sidebarWidthPercent: state.rightPercent,
        topPercent: state.topPercent,
        borderStyle: state.borderStyle,
        showResetRow: state.showResetRow,
        showKeyHintRow: state.showKeyHintRow,
        cdMode: state.cdMode,
        showHiddenFiles: state.showHiddenFiles,
      };
      const updated = cycleSettingValue(currentCfg, item.key, delta);
      try {
        if (!demo) saveConfig({ [item.key]: updated[item.key] }, env);
      } catch {
        state.showSettings = false;
        return showToast('保存失败', 'Save failed');
      }
      state.topPercent = updated.topPercent;
      themeName = updated.theme;
      state.language = updated.language;
      state.theme = updated.theme;
      state.borderStyle = updated.borderStyle;
      state.showResetRow = updated.showResetRow;
      state.showKeyHintRow = updated.showKeyHintRow;
      state.cdMode = updated.cdMode;
      if (state.showHiddenFiles !== updated.showHiddenFiles) {
        state.showHiddenFiles = updated.showHiddenFiles;
        state.tree.showHidden = updated.showHiddenFiles;
        state.tree.refresh();
      }
      if (['sidebarWidthPercent', 'showResetRow', 'showKeyHintRow'].includes(item.key)) {
        state.rightPercent = updated.sidebarWidthPercent;
        resizeNative();
      } else {
        draw();
      }
    }
  };

  const changeDirectory = async (target, action) => {
    try {
      if (!statSync(target).isDirectory()) return showToast('请选择目录', 'Select a directory');
    } catch {
      return showToast('目录不存在或无法访问', 'Directory unavailable');
    }
    if (action === 'reload') {
      restorePanel();
      state.tree.setRoot(target);
      state.cursor = 0;
      sendControl({ action: 'reload_cd', targetDir: target });
      state.focusArea = 2;
      showToast('已触发重载进入目录', 'Starting a new session…');
    } else if (action === 'add-dir') {
      const cmd = formatAddDirCommand(target);
      if (cmd) sendInput(Buffer.from(cmd));
      state.focusArea = 2;
      showToast('已填入 /add-dir 命令，回车确认', 'Press Enter to confirm /add-dir');
    } else if (action === 'browse') {
      state.area4Tab = 0;
      state.scroll = 0;
      state.tree.setRoot(target);
      state.cursor = 0;
      await refreshHeavy();
      draw();
    }
  };

  function resume(h) {
    if (!h || demo) return;
    if (!h.available) return showToast('会话记录缺失', 'Missing transcript');
    restorePanel();
    state.showSettings = false;
    const owner = conversationOwner(h.id, env);
    if (owner === sessionId) {
      state.focusArea = 2;
      draw();
      return;
    }
    if (owner) return showToast('该对话已在其他窗口打开', 'Open in another window');
    sendControl({ action: 'resume_session', conversationId: h.id, targetDir: h.workspacePath });
    state.focusArea = 2;
    showToast(`正在恢复: ${truncateWidth(h.title, 16)}`, `Resuming: ${truncateWidth(h.title, 16)}`);
  }

  const review = createReview(state, env, draw);
  function restorePanel() {
    if (!state.maximized) return;
    Object.assign(state, state.savedPanel);
    state.savedPanel = null;
    state.maximized = null;
    state.sidebarCollapsed = false;
    resizeNative();
  }

  function maximize() {
    if (state.maximized) return restorePanel();
    const { focusArea, cursor, cursor5, scroll, area4Tab, area5Tab, scrollback } = state;
    state.savedPanel = { focusArea, cursor, cursor5, scroll, area4Tab, area5Tab,
      scrollback: scrollback ? { ...scrollback } : null };
    state.maximized = focusArea;
    state.sidebarCollapsed = focusArea === 2;
    resizeNative();
  }

  function activate(cmd) {
    state.cdPrompt = null;
    state.showHelp = state.filterMode = false;
    state.showSettings = false;
    state.shellView = null;
    if (cmd === 'maximize') return maximize();
    if (cmd === 'layout') return resizeNative();
    restorePanel();
    if (cmd === 'theme') {
      const next = nextTheme(themeName);
      try {
        if (!demo) saveConfig({ theme: next }, env);
        state.theme = themeName = next;
      } catch {
        return showToast('保存失败', 'Save failed');
      }
    } else if (cmd === 'agents' || cmd === 'changes') {
      state.focusArea = 5;
      selectSessionTab(cmd === 'agents' ? 2 : 4);
    } else {
      state.focusArea = 4;
      state.gitDiffText = '';
      state.area4Tab = { files: 0, git: 1, artifacts: 4 }[cmd];
      state.cursor = state.scroll = 0;
    }
    draw();
  }

  const commands = createCommands({ state, env, draw, demo, framed: true, activate, resume });

  const handleSidebarKey = async k => {
    if (!state.cdPrompt && !state.showHelp && state.focusArea === 5 && handleSessionKey(state, k, commands, draw)) return;
    if (k === 'ctrl_c') { cleanupAndExit(); return; }

    if (state.filterMode) {
      if (k === 'esc') { state.filterMode = false; state.filterInput = ''; state.tree.setFilter(''); }
      else if (k === 'enter') { state.filterMode = false; }
      else if (k === 'backspace') { state.filterInput = Array.from(state.filterInput).slice(0, -1).join(''); state.tree.setFilter(state.filterInput); state.cursor = 0; }
      draw();
      return;
    }

    if (state.cdPrompt) {
      const target = state.cdPrompt;
      state.cdPrompt = null;
      const action = { 1: 'reload', 2: 'add-dir', 3: 'browse' }[k];
      if (action) return changeDirectory(target, action);
      draw();
      return;
    }

    if (state.showHelp) {
      if (k === '?' || k === 'esc' || k === 'q') state.showHelp = false;
      draw();
      return;
    }
    if (state.focusArea === 4 && state.area4Tab === 3 && state.scriptOutput && k === 'esc') { state.scriptOutput = null; draw(); return; }
    if (state.focusArea === 4 && state.area4Tab === 1 && state.gitDiffText && k === 'esc') { state.gitDiffText = ''; draw(); return; }

    if (k === 'esc') { state.focusArea = 2; draw(); return; }
    if (['1', '2', '3', '4', '5'].includes(k)) {
      const idx = Number(k) - 1;
      if (state.focusArea === 4) { state.area4Tab = idx; state.cursor = 0; state.scroll = 0; }
      else if (idx < state.sessionTabCount) selectSessionTab(idx);
      draw();
      return;
    }
    if (k === '?') { state.showHelp = true; draw(); return; }
    if (k === 'q') { cleanupAndExit(); return; }
    if (k === 't') return activate('theme');
    if (k === '[' || k === 'h' || k === 'left') {
      if (state.focusArea === 4) { state.area4Tab = (state.area4Tab + 4) % 5; state.cursor = 0; state.scroll = 0; }
      else selectSessionTab(state.area5Tab - 1);
      draw();
      return;
    }
    if (k === ']' || k === 'l' || k === 'right') {
      if (state.focusArea === 4) { state.area4Tab = (state.area4Tab + 1) % 5; state.cursor = 0; state.scroll = 0; }
      else selectSessionTab(state.area5Tab + 1);
      draw();
      return;
    }
    if (k === 'r') {
      state.tree.refresh();
      state.cursor = state.scroll = 0;
      refreshFast();
      await refreshHeavy();
      showToast('已刷新', 'Refreshed');
      return;
    }

    const L = layout;
    if (k === 'j' || k === 'down') {
      if (state.focusArea === 4) {
        const len = state.area4Tab === 0 ? state.tree.rows.length
          : state.area4Tab === 1 ? (state.gitShowBranches ? state.git.branches.length : state.git.files.length)
            : state.area4Tab === 2 ? state.bookmarks.length
              : state.area4Tab === 3 ? state.scripts.length : (state.activity?.artifacts.length || 0);
        if (len > 0) state.cursor = Math.min(len - 1, state.cursor + 1);
        const bodyH = Math.max(1, L.box4InnerH - 1);
        if (state.cursor >= state.scroll + bodyH) state.scroll = state.cursor - bodyH + 1;
      } else if (sessionRows(state).length > 0) {
        state.cursor5 = Math.min(sessionRows(state).length - 1, state.cursor5 + 1);
      }
      draw();
      return;
    }
    if (k === 'k' || k === 'up') {
      if (state.focusArea === 4) {
        state.cursor = Math.max(0, state.cursor - 1);
        if (state.cursor < state.scroll) state.scroll = state.cursor;
      } else if (state.area5Tab !== 0 || state.shellCount) {
        state.cursor5 = Math.max(0, state.cursor5 - 1);
      }
      draw();
      return;
    }

    if (state.focusArea === 4) {
      if (demo && ((state.area4Tab === 0 && k === 'b') || (state.area4Tab === 2 && k === 'd'))) return;
      if (state.area4Tab === 0) {
        if (k === 'a') { state.tree.toggleHidden(); state.cursor = 0; draw(); return; }
        if (k === '/') { state.filterDecoder = new StringDecoder('utf8'); state.filterMode = true; state.filterInput = state.tree.filter; draw(); return; }
        if (k === 'b') {
          const target = selectedDirForCd() || state.tree.rootDir;
          const res = toggleBookmark(target, null, env);
          state.bookmarks = res.list;
          showToast(res.added ? '已收藏' : '已取消收藏', res.added ? 'Bookmarked' : 'Bookmark removed');
          return;
        }
        const row = state.tree.rows[state.cursor];
        if (k === 'shift_left' || k === 'shift_right') {
          if (row?.isDir && !row.isParent && row.expanded !== (k === 'shift_right')) {
            state.tree.toggleExpand(row.path);
            draw();
          }
          return;
        }
        if (k === 'enter' && row?.isDir) return changeDirectory(row.path, 'browse');
        if (k === 'i' || k === 'enter') {
          if (row && !row.isParent) {
            sendInput(Buffer.from(`@${row.path} `));
            state.focusArea = 2;
            showToast('已插入 @path', 'Inserted @path');
          }
          return;
        }
      } else if (state.area4Tab === 1) {
        if (k === 's') { state.gitShowBranches = !state.gitShowBranches; state.cursor = 0; draw(); return; }
        if (k === 'enter') {
          if (state.gitShowBranches) {
            const b = state.git.branches[state.cursor];
            if (b) {
              if (demo) return showToast('离线演示', 'Offline demo');
              const root = state.tree.rootDir;
              if (state.checkingOut) return;
              state.checkingOut = true;
              const res = await checkoutBranch(root, b.name);
              state.checkingOut = false;
              if (root !== state.tree.rootDir) return;
              showToast(res.ok ? `已切到 ${b.name}` : res.error, res.ok ? `Switched to ${b.name}` : res.error);
              state.gitShowBranches = false;
              await refreshGit(state);
            }
          } else {
            const f = state.git.files[state.cursor];
            if (f) await previewGitFile(state, f);
          }
          draw();
          return;
        }
      } else if (state.area4Tab === 2) {
        if (k === 'd') {
          const b = state.bookmarks[state.cursor];
          if (b) { state.bookmarks = removeBookmark(b.path, env); state.cursor = Math.max(0, state.cursor - 1); showToast('已删除书签', 'Bookmark removed'); }
          return;
        }
      } else if (state.area4Tab === 4 && k === 'enter') {
        const path = state.activity?.artifacts[state.cursor];
        if (path && !demo && !await openArtifact(path).catch(() => false)) showToast('无法打开产出物', 'Cannot open artifact');
        return;
      } else if (state.area4Tab === 3 && k === 'enter') {
        const s = state.scripts[state.cursor];
        if (demo) return showToast('离线演示', 'Offline demo');
        if (s) runScriptInline(state, s, draw);
      }
    }

    const directoryKey = k === 'ctrl_enter' || k === 'ctrl_g' || k === 'c';
    const openBookmark = state.area4Tab === 2 && k === 'enter';
    if (state.focusArea === 4 && (directoryKey || openBookmark)) {
      const target = selectedDirForCd();
      if (!target) return;
      if (state.cdMode !== 'ask') return changeDirectory(target, state.cdMode);
      state.cdPrompt = target;
      draw();
      return;
    }

    if (state.focusArea === 5 && state.area5Tab === 0 && k === 'enter') {
      const task = shellRows(state)[state.cursor5];
      if (!task) return;
      restorePanel();
      if (task.id === 'manager') return manageShell();
      state.shellView = { task, output: shellOutput(task), scroll: 0 };
      draw();
      return;
    }
    if (state.focusArea === 5 && state.area5Tab === state.historyTab && k === 'enter') {
      resume(state.history[state.cursor5]);
    }
  };

  // A failed backend start must leave the terminal in its original mode.
  bridge?.on('dirty', () => { void syncNativeFrame(); });
  bridge?.on('exit', cleanupAndExit);
  bridge?.start();
  const onFocus = async focused => {
    if (!tabStatus) return;
    const revision = ++focusRevision;
    hidden = !focused;
    if (hidden) cancelSelection();
    if (!focused) {
      const visible = await tabStatus.isTabVisible();
      if (revision !== focusRevision || !visible || exiting) return;
      hidden = false;
    }
    draw();
  };
  screen.enter({ focusEvents: Boolean(tabStatus) });
  process.stdout.write('\x1b[?1002h\x1b[?1006h\x1b[?2004h');
  draw();
  if (bridge) setTimeout(() => { void syncNativeFrame(); }, 180).unref();

  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  const dispatch = createKeyDispatcher({
    state, bridge, demo, cleanupAndExit, manageShell, scrollChat, jumpTurn,
    getLayout: () => layout, draw, handleSettingsKey, handleSidebarKey, sendInput,
  });
  process.stdin.on('data', createFramedInput(event => {
    if (hidden) void onFocus(true);
    const { name } = event;
    if (narrow()) {
      if (demo && name === 'ctrl_c') return cleanupAndExit();
      if (event.raw) bridge?.sendRawBytes(event.raw);
      return;
    }
    if (name === 'f6') cancelSelection();
    if (commands.handle(event)) return;
    if (state.maximized && ['esc', 'f3', 'ctrl_rb', 'f4'].includes(name)) {
      restorePanel();
      if (name === 'esc') return;
    }
    if (state.maximized && state.maximized !== 2 && !state.filterMode && !state.cdPrompt &&
        (['text', 'paste'].includes(event.type) || name === 'tab')) restorePanel();
    if (event.type === 'selection') return handleSelection(event);
    if (selection) {
      cancelSelection();
      draw();
    }
    dispatch(event);
  }, onFocus));

  process.on('SIGINT', cleanupAndExit);
  process.on('SIGTERM', cleanupAndExit);
  process.on('SIGHUP', cleanupAndExit);
  process.on('SIGWINCH', resizeNative);

  stopRefresh = scheduleRefresh({ state, dir: bridge && runtimeDir, fast: refreshFast,
    slow: refreshHeavy, draw, capture: bridge && syncNativeFrame });
}
