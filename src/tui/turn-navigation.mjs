import { refreshTurns, turnTargets, turnPreview } from '../data/chat-turns.mjs';

export function createTurnNavigation(state, bridge, getLayout, draw) {
  const scrollChat = async button => {
    const delta = (button & 1) ? -3 : 3;
    const view = state.scrollback;
    if (view?.targets) {
      const top = Math.max(0, view.top - delta);
      if (delta < 0 && top + getLayout().box1InnerH >= view.lines.length) {
        state.scrollback = null;
      } else {
        view.top = top;
        if (view.lines === view.source) {
          view.selected = view.targets.findLastIndex(target => target.row <= top);
          if (view.selected < 0) view.selected = undefined;
        }
      }
      draw();
      return;
    }
    if (!state.scrollback && delta < 0) return;
    const history = state.scrollback ||= { offset: 0, lines: null };
    history.offset = Math.max(0, history.offset + delta);
    if (!history.offset) {
      state.scrollback = null;
      draw();
      return;
    }
    if (!history.lines) {
      if (history.loading) return;
      history.loading = true;
      const lines = await bridge.captureChatHistory().catch(() => []);
      if (state.scrollback !== history) return;
      history.lines = lines;
    }
    const limit = Math.max(0, history.lines.length - getLayout().box1InnerH);
    history.offset = Math.min(history.offset, limit);
    if (!history.offset) state.scrollback = null;
    draw();
  };

  const jumpTurn = async direction => {
    let view = state.scrollback;
    if (view?.pending != null) {
      view.pending += direction;
      return;
    }
    if (!view?.targets) {
      const previous = view;
      if (!previous && direction > 0) return;
      view = { pending: direction };
      state.scrollback = view;
      const [source] = await Promise.all([
        previous?.lines || bridge.captureChatHistory().catch(() => []),
        refreshTurns(state),
      ]);
      if (state.scrollback !== view) return;
      view.source = source;
      view.targets = turnTargets(source, state.turnIndex?.turns);
      direction = view.pending;
      delete view.pending;
      if (!view.targets.length || direction === 0) {
        state.scrollback = previous;
        draw();
        return;
      }
      view.selected = view.targets.length;
      if (previous?.lines) {
        const top = source.length - previous.offset - getLayout().box1InnerH;
        view.selected = view.targets.findLastIndex(target => target.row <= top);
        if (direction < 0 && view.targets[view.selected]?.row !== top) view.selected++;
      }
    }
    if (direction > 0 && view.selected + direction >= view.targets.length) {
      view.pending = direction;
      await refreshTurns(state);
      if (state.scrollback !== view) return;
      direction = view.pending;
      delete view.pending;
    }
    const turns = state.turnIndex?.turns;
    if (turns?.length > view.targets.length) {
      view.targets.push(...turns.slice(view.targets.length));
    }
    const selected = Math.max(0, (view.selected ?? -1) + direction);
    const target = view.targets[selected];
    if (!target) {
      state.scrollback = null;
    } else {
      view.selected = selected;
      view.lines = target.row == null ? turnPreview(target, getLayout().box1InnerW) : view.source;
      view.top = target.row ?? 0;
    }
    draw();
  };

  return { scrollChat, jumpTurn };
}
