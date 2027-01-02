import { splitNativeClaudeScreen } from '../backends/tmux-frame.mjs';

export function nativeWheel(event, layout) {
  if (event.x < 1 || event.y < 1 || event.x > layout.leftW || event.y > layout.box1H) return null;
  const x = Math.max(1, Math.min(layout.ptyW, event.x - 2));
  const y = Math.max(1, Math.min(layout.ptyH, event.y - 1));
  return Buffer.from('\x1b[<' + event.button + ';' + x + ';' + y + 'M');
}

export function createKeyDispatcher({
  state, bridge, demo, cleanupAndExit, manageShell, scrollChat, jumpTurn,
  getLayout, draw, handleSettingsKey, handleSidebarKey, sendInput,
}) {
  return event => {
    const { name, raw } = event;
    if (demo && name === 'ctrl_c') return cleanupAndExit();
    if (state.openTasksUntil) state.openTasksUntil = 0;
    if (state.shellView) {
      const view = state.shellView;
      if (event.type === 'wheel' || name === 'up' || name === 'down') {
        const delta = event.type === 'wheel' ? (event.button & 1 ? 3 : -3) : name === 'up' ? -1 : 1;
        view.scroll = Math.min(view.maxScroll, Math.max(0, view.scroll + delta));
        draw();
        return;
      }
      if (event.type === 'text' && /^[mM]$/.test(raw.toString())) return manageShell();
      state.shellView = null;
      draw();
      if (['enter', 'esc', 'left'].includes(name) || raw?.toString() === ' ') return;
    }
    if (event.type === 'wheel') {
      if (state.showSettings || state.maximized === 4 || state.maximized === 5 || !bridge) return;
      const bytes = nativeWheel(event, getLayout());
      if (!bytes) return;
      if (state.scrollback?.pending != null) return;
      if (state.nativeMouse && !state.scrollback?.targets) bridge.sendRawBytes(bytes);
      else void scrollChat(event.button);
      return;
    }
    if (name === 'f4') {
      state.showSettings = !state.showSettings;
      if (state.showSettings) state.settingsCursor = 0;
      state.cdPrompt = null;
      state.filterMode = false;
      state.showHelp = false;
      if (!state.showSettings) state.focusArea = 2;
      draw();
      return;
    }
    if (state.showSettings) {
      if (name === 'ctrl_c') return cleanupAndExit();
      if (event.type === 'key') handleSettingsKey(name);
      else if (event.type === 'text' && raw.toString() === ' ') handleSettingsKey(' ');
      return;
    }
    if (name === 'f3' || name === 'ctrl_rb') {
      state.cdPrompt = null;
      state.filterMode = false;
      state.showHelp = false;
      state.focusArea = state.focusArea === 2 ? 4 : state.focusArea === 4 ? 5 : 2;
      draw();
      return;
    }
    if (state.focusArea === 2) {
      if (bridge && (name === 'alt_up' || name === 'alt_down') &&
          !splitNativeClaudeScreen(state.capturedLines, state.nativeCursor).overlay) {
        void jumpTurn(name === 'alt_up' ? -1 : 1);
        return;
      }
      sendInput(raw);
      return;
    }
    if (state.filterMode) {
      if (event.type === 'key') {
        if (name) void handleSidebarKey(name);
      } else {
        const text = event.type === 'paste' ? raw.subarray(6, -6).toString() : state.filterDecoder.write(raw);
        state.filterInput += text.replace(/[\x00-\x1f\x7f]/g, '');
        state.tree.setFilter(state.filterInput);
        state.cursor = 0;
        state.scroll = 0;
        draw();
      }
      return;
    }
    if (event.type === 'key' && name !== 'tab') {
      if (name) void handleSidebarKey(name);
      return;
    }
    if (state.cdPrompt && event.type === 'text' && /^[123]/.test(raw.toString())) {
      void handleSidebarKey(String.fromCharCode(raw[0]));
      if (raw.length === 1) return;
      sendInput(raw.subarray(1));
    } else {
      sendInput(raw);
    }
    state.cdPrompt = null;
    state.filterMode = false;
    state.showHelp = false;
    state.focusArea = 2;
    draw();
  };
}
