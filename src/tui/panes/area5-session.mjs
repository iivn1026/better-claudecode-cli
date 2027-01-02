import { agentRows, agentText } from './agents.mjs';
import { shellRows } from '../../data/shell-tasks.mjs';
import { renderTurnFiles } from './turn-files.mjs';
import { formatCompactTabs, visibleRows } from '../renderer.mjs';
import { renderHistoryPane } from './area5-history.mjs';
import { displayWidth, truncateWidth } from '../../core/text.mjs';

export function renderSessionPane(state, width, height, theme) {
  const en = state.language === 'en';
  const tel = state.telemetry;
  const cost = tel?.cost?.usd;
  const lines = [
    theme.titleActive(truncateWidth(tel?.model || 'Claude Code', width)),
    theme.muted(en ? 'Working directory' : '工作目录'),
    theme.text(truncateWidth(state.projectDir, width)),
  ];
  if (tel?.context) {
    lines.push(theme.text(`Ctx ${tel.context?.usedPercentage?.toFixed(0) ?? '--'}% · Hit ${(tel.sessionCacheRate ?? tel.requestCacheRate)?.toFixed(0) ?? '--'}%`));
    if (tel.turnRequests) lines.push(theme.muted((en ? 'Turn requests ' : '本轮请求 ') + tel.turnRequests));
    lines.push(theme.text(`In ${tel.totals?.input ?? '--'} · Out ${tel.totals?.output ?? '--'}`));
    if (tel.tps) lines.push(theme.text('TPS ' + tel.tps.toFixed(1)));
    if (!tel.relay && Number.isFinite(cost)) lines.push(theme.text((en ? 'Cost $' : '费用 $') + cost.toFixed(4)));
  }
  const tasks = shellRows(state);
  if (tasks.length) {
    const count = Math.min(tasks.length, Math.max(1, height - Math.min(lines.length, 4) - 1));
    lines.length = Math.min(lines.length, Math.max(0, height - count - 1));
    const heading = en ? '─ Background · Enter ' : '─ 后台任务 · Enter ';
    lines.push(theme.muted(truncateWidth(heading + '─'.repeat(width), width, '')));
    const cursor = Math.min(state.cursor5 || 0, tasks.length - 1);
    for (const [idx, task] of visibleRows(tasks, count, cursor)) {
      const label = truncateWidth('● ' + (task.name || task.id), width);
      lines.push(state.activeArea === 5 && state.paneFocused && idx === cursor
        ? theme.highlightBg(label) : theme.ok(label));
    }
    return lines;
  }
  lines.push(theme.muted(en ? '→ History · Agents · Steps · Changes' : '→ 历史 · 代理 · 步骤 · 改动'));
  return lines.slice(0, height);
}

export function sessionRows(state) {
  if (state.area5Tab === 0) return shellRows(state);
  if (state.area5Tab === 1) return state.history;
  if (state.area5Tab === 2) return agentRows(state);
  if (state.area5Tab === 4) return state.review ? state.review.turn?.changes || [] : state.activity?.changes || [];
  if (state.area5Tab === 3) return [...(state.activity?.steps || []), ...(state.timeline?.events || [])];
  return [];
}

export function effortLabel(state) {
  const level = state.nativeEffort || state.telemetry?.effort;
  return level === 'Xhigh' ? 'XHigh' : level || '';
}

export function sessionTabs(state, width, focused, theme, agentsLit) {
  const labels = state.language === 'en' ? ['Status', 'History', 'Agents', 'Steps', 'Changes'] : ['状态', '历史', '代理', '步骤', '改动'];
  const active = state.area5Tab;
  const tabs = formatCompactTabs(labels, active, focused, theme, agentsLit ? 2 : -1);
  const effort = effortLabel(state);
  // Reserve the border and padding around both header fields.
  if (!effort || displayWidth(tabs) + effort.length + 8 <= width) return tabs;
  const label = '[' + labels[active] + ']';
  const title = focused ? theme.tabActive(label) : theme.titleMuted(label);
  return agentsLit ? theme.ok('●') + title : title;
}

export function activitySummary(state) {
  const { running, steps } = state.activity || {};
  const parts = [];
  const effort = effortLabel(state);
  if (effort) parts.push(effort);
  if (running) parts.push((state.language === 'en' ? 'Agents ' : '代理 ') + running);
  if (steps?.length) {
    const done = steps.filter(step => step.status === 'completed').length;
    parts.push((state.language === 'en' ? 'Steps ' : '步骤 ') + done + '/' + steps.length);
  }
  return parts.join(' · ');
}

function timelineLines(state, width, height, theme, focused) {
  const events = state.timeline.events;
  const steps = state.activity?.steps || [];
  const en = state.language === 'en';
  const cursor = Math.min(state.cursor5 || 0, steps.length + events.length - 1);
  const onTask = cursor < steps.length;
  const taskHeight = Math.min(steps.length || 1, Math.floor(height / 2), Math.max(0, height - 2));
  const lines = [];
  if (taskHeight && steps.length) {
    lines.push(...renderTasks(state, width, taskHeight, theme, steps, focused && onTask));
  } else if (taskHeight) {
    lines.push(theme.muted(truncateWidth(en ? 'No tasks yet' : '暂无任务步骤', width)));
  }
  if (height > 1) lines.push(theme.muted(truncateWidth(en ? '─ Execution timeline ─' : '─ 执行时间轴 ─', width)));
  const selected = Math.max(0, cursor - steps.length);
  for (const [idx, event] of visibleRows(events, height - lines.length, selected)) {
    let marker = theme.ok('·');
    if (event.status === 'failed') marker = theme.err('×');
    if (event.status === 'pending') marker = theme.warn('○');
    const label = `#${event.number} `;
    const detail = event.detail ? `${event.name} "${event.detail}"` : event.name;
    const body = truncateWidth(label + detail, Math.max(0, width - 2));
    const text = theme.muted(body.slice(0, label.length)) + theme.text(body.slice(label.length));
    const highlight = focused && !onTask && idx === selected;
    lines.push(marker + ' ' + (highlight ? theme.highlightBg(body) : text));
  }
  return lines;
}

export function renderSessionTab(state, width, height, theme) {
  if (state.area5Tab === 0) return renderSessionPane(state, width, height, theme);
  if (state.area5Tab === 1) return renderHistoryPane(state, width, height, theme);
  if (state.area5Tab === 4) return renderTurnFiles(state, width, height, theme, 5);
  const focused = state.paneFocused && state.activeArea === 5;
  if (state.area5Tab === 3 && state.timeline?.events.length) {
    return timelineLines(state, width, height, theme, focused);
  }
  return renderTasks(state, width, height, theme, sessionRows(state), focused);
}

function renderTasks(state, width, height, theme, list, focused) {
  const agents = state.area5Tab === 2;
  const en = state.language === 'en';
  if (!list.length) {
    if (agents && !state.activity) return [theme.muted(en ? 'No hook data' : '暂无 Hooks 数据'),
      theme.muted(en ? 'Agent events require hooks' : '需启用 Hooks 才能记录代理')];
    const empty = agents ? (en ? 'No agents yet' : '暂无代理记录') : (en ? 'No tasks yet' : '暂无任务步骤');
    return [theme.muted(empty)];
  }
  const labels = en
    ? { running: 'Running', ended: 'Ended', submitted: 'Submitted', background: 'Background', pending: 'Pending', in_progress: 'Active', completed: 'Done' }
    : { running: '运行中', ended: '已结束', submitted: '已提交', background: '后台运行', pending: '待处理', in_progress: '进行中', completed: '已完成' };
  const activeStep = agents ? -1 : list.findIndex(item => item.status === 'in_progress');
  const cursor = !focused && activeStep >= 0 ? activeStep : Math.min(state.cursor5, list.length - 1);
  const lines = [];
  for (const [idx, item] of visibleRows(list, height, cursor)) {
    const active = ['running', 'in_progress', 'background', 'submitted'].includes(item.status);
    const marker = active ? '●' : item.status === 'completed' ? '✓' : '○';
    const tag = agents ? item.id.slice(-6) : '#' + (item.id || (idx + 1));
    const body = agents ? agentText(item, labels[item.status], en) : [labels[item.status], tag, item.name].join(' ');
    const text = truncateWidth(marker + ' ' + body, width);
    if (idx === cursor && focused) lines.push(theme.highlightBg(text));
    else lines.push(active ? theme.ok(text) : theme.text(text));
  }
  return lines;
}
