// Each request may appear repeatedly as streamed assistant blocks. Keep its
// latest counters. Cumulative session counters represent a high-water mark.
const fields = ['input', 'cacheRead', 'cacheWrite', 'output', 'usd'];
const count = n => Number.isFinite(n) && n >= 0 ? n : null;

export function usageIds(row) {
  const ids = [];
  const request = row.requestId || row.request_id;
  if (request) ids.push('request:' + request);
  if (row.message?.id) ids.push('message:' + row.message.id);
  if (row.uuid) ids.push('row:' + row.uuid);
  return ids;
}

export function usageLedger() {
  const aliases = new Map();
  const messages = new Map();
  const snapshots = {};
  const totals = {};
  let incomplete = false;
  function record(row) {
    const usage = row.message?.usage || row.usage;
    const snapshot = row.context_window || row.total_usage;
    if (snapshot || row.cost?.total_cost_usd != null) {
      const values = {
        input: snapshot?.total_input_tokens ?? snapshot?.input_tokens,
        output: snapshot?.total_output_tokens ?? snapshot?.output_tokens,
        cacheRead: snapshot?.cache_read_input_tokens,
        cacheWrite: snapshot?.cache_creation_input_tokens,
        usd: row.cost?.total_cost_usd,
      };
      for (const key of fields) {
        if (count(values[key]) == null) continue;
        const old = snapshots[key] ?? 0;
        snapshots[key] = old + Math.max(0, values[key] - old);
      }
    }
    if (row.type !== 'assistant') return;
    const ids = usageIds(row);
    if (!ids.length) { incomplete = true; return; }
    const key = ids.map(id => aliases.get(id)).find(Boolean) || ids[0];
    for (const id of ids) aliases.set(id, key);
    const prior = messages.get(key) || {};
    const values = {
      input: usage?.input_tokens,
      output: usage?.output_tokens,
      cacheRead: usage?.cache_read_input_tokens,
      cacheWrite: usage?.cache_creation_input_tokens,
      usd: row.costUSD ?? row.cost_usd ?? usage?.cost_usd,
    };
    for (const field of fields) {
      if (count(values[field]) == null) continue;
      const delta = values[field] - (prior[field] ?? 0);
      totals[field] = (totals[field] ?? 0) + delta;
      prior[field] = values[field];
    }
    messages.set(key, prior);
  }
  function summary({ ignoreSnapshots = false } = {}) {
    const result = { requests: messages.size, partial: incomplete, coverage: {}, missing: {} };
    for (const key of fields) {
      const known = [...messages.values()].filter(m => m[key] != null).length;
      result.coverage[key] = known;
      const snapshot = ignoreSnapshots ? null : snapshots[key];
      result[key] = snapshot ?? totals[key] ?? null;
      result.missing[key] = snapshot == null && (incomplete || known < messages.size);
      if (result.missing[key]) result.partial = true;
    }
    return result;
  }
  return { record, summary };
}

export function sumUsage(sessions) {
  const result = { sessions: sessions.length, coverage: {}, partial: {} };
  for (const field of fields) {
    const known = sessions.filter(session => session[field] != null);
    result[field] = known.length ? known.reduce((total, session) => total + session[field], 0) : null;
    result.coverage[field] = known.length;
    result.partial[field] = known.some(session => session.missing[field]) || known.length < sessions.length;
  }
  return result;
}
