import { readSession } from '../data/session-review.mjs';
import { cleanInlineText } from '../core/text.mjs';
import { agentRows } from './panes/agents.mjs';

export function createReview(state, env, draw) {
  let job;
  function close() {
    job?.abort();
    job = null;
    state.review = null;
  }
  function sync() {
    const view = state.scrollback;
    const target = view?.targets?.[view.selected];
    const id = state.telemetry?.conversationId;
    if (!target) {
      if (state.review) {
        state.cursor5 = state.review.previous;
        state.area5Tab = state.review.tab;
        close();
      }
      return;
    }
    if (state.review?.target === target && state.review.id === id) return;
    const previous = state.review?.previous ?? state.cursor5;
    const tab = state.review?.tab ?? state.area5Tab;
    close();
    const review = state.review = { target, previous, tab, id, loading: Boolean(id && target.key) };
    state.area5Tab = 4;
    state.cursor5 = 0;
    if (!review.loading) return;
    job = new AbortController();
    const ctx = { cwd: state.projectDir, telemetry: state.telemetry, env, signal: job.signal };
    readSession(ctx, id).then(turns => {
      review.turn = turns.find(turn => turn.key === target.key);
    }).catch(error => { review.error = error.code || 'unknown'; }).finally(() => {
      if (state.review !== review) return;
      review.loading = false;
      draw();
    });
  }
  return { sync, close };
}

export function turnSummary(turn, en) {
  const unknown = en ? 'Not recorded' : '未记录';
  const time = date => Number.isFinite(date) ? new Date(date).toLocaleTimeString('en-GB') : unknown;
  const duration = Number.isFinite(turn.duration) ? (turn.duration / 1000).toFixed(1) + 's' : unknown;
  const status = turn.status === 'done' ? (en ? 'Done' : '完成') : turn.status === 'error' ? (en ? 'Failed' : '失败') : unknown;
  return [
    '#' + turn.number + ' ' + cleanInlineText(turn.prompt, 180),
    status + ' · ' + duration + ' · ' + (en ? 'Tools ' : '工具 ') + turn.tools,
    time(turn.started) + ' → ' + time(turn.ended),
    'In ' + (turn.usage.input ?? unknown) + ' · Out ' + (turn.usage.output ?? unknown),
    (en ? 'Cost USD ' : '费用 USD ') + (turn.usage.usd ?? unknown),
    (en ? 'Cache R/W ' : '缓存读/写 ') + (turn.usage.cacheRead ?? unknown) + '/' + (turn.usage.cacheWrite ?? unknown),
  ];
}

export function changeLines(change, en) {
  const reasons = {
    large: en ? 'File exceeds 64 KiB' : '单文件超过 64 KiB',
    limit: en ? 'Session exceeds 1 MiB' : '会话差异超过 1 MiB',
    binary: en ? 'Binary file' : '二进制文件',
    external: en ? 'External changes possible' : '可能包含外部并发修改',
  };
  const rows = [cleanInlineText(change.path, 4096), ({ add: en ? 'New' : '新增', delete: en ? 'Deleted' : '删除', edit: en ? 'Edited' : '修改' })[change.action] || change.action];
  if (change.diff?.length) rows.push(...change.diff);
  else rows.push(reasons[change.reason] || (en ? 'Diff not recorded' : '差异未记录'));
  return rows;
}

export function handleSessionKey(state, key, commands, draw) {
  if (state.area5Tab === 1 && key === 'f2') {
    commands.open('history');
    return true;
  }
  if (state.area5Tab === 4 && key === 'enter') {
    if (state.review?.error === 'EFBIG') return true;
    if (state.review?.error) {
      state.review.target = null;
      draw();
      return true;
    }
    const turn = state.review?.turn;
    const changes = state.review ? turn?.changes : state.activity?.changes;
    const item = changes?.[state.cursor5];
    const lines = change => changeLines(change, state.language === 'en');
    if (item && state.review) commands.open('diff', lines(item));
    else if (item) commands.liveDiff(item, lines);
    return true;
  }
  if (state.area5Tab !== 2) return false;
  const item = agentRows(state)[state.cursor5];
  if (!item?.branch || !['enter', 'left', 'right'].includes(key)) return false;
  const folded = state.folded ||= new Set();
  if (key === 'left' || (key === 'enter' && !item.folded)) folded.add(item.id);
  else if (key === 'enter' || item.folded) folded.delete(item.id);
  else return false;
  draw();
  return true;
}
