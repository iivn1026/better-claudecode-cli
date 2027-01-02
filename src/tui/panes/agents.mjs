export function agentRows(state) {
  const list = state.activity?.agents || [];
  const ids = new Set(list.map(a => a.id));
  const children = new Map();
  const roots = [];
  const orphans = [];
  for (const item of list) {
    if (!item.parentId) roots.push(item);
    else if (!ids.has(item.parentId)) orphans.push(item);
    else {
      if (!children.has(item.parentId)) children.set(item.parentId, []);
      children.get(item.parentId).push(item);
    }
  }
  const rows = [];
  const visited = new Set();
  function visit(item, depth, hidden, orphan = false) {
    if (visited.has(item.id)) return;
    visited.add(item.id);
    const folded = state.folded?.has(item.id);
    const members = children.get(item.id) || [];
    if (!hidden) rows.push({ ...item, depth, orphan, branch: members.length > 0, folded });
    for (const child of members) visit(child, depth + 1, hidden || folded);
  }
  for (const item of roots) visit(item, 0, false);
  for (const item of orphans) visit(item, 0, false, true);
  // Malformed cyclic parent references must not hide the rest of the tree.
  for (const item of list) if (!visited.has(item.id)) visit(item, 0, false, true);
  return rows;
}

export function agentText(item, status, en, now = Date.now()) {
  const prefix = '  '.repeat(Math.min(5, item.depth)) + (item.branch ? (item.folded ? '▸ ' : '▾ ') : '');
  const end = item.status === 'ended' ? item.ended : now;
  const seconds = Math.floor((end - item.started) / 1000);
  const duration = Number.isFinite(seconds) && seconds >= 0 ? seconds + 's' : '--';
  const group = item.orphan ? (en ? '? parent ' : '未知父级 ') : '';
  return prefix + group + (status || '--') + ' ' + duration + ' ' + item.name + ' ' + item.id.slice(-6);
}
