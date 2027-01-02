import { watch } from 'node:fs';

export function serializeRefresh(task) {
  let pending;
  let queued = false;
  return () => {
    if (pending) {
      queued = true;
      return pending;
    }
    pending = Promise.resolve().then(async () => {
      do {
        queued = false;
        await task();
      } while (queued);
    }).finally(() => { pending = null; });
    return pending;
  };
}

export function scheduleRefresh({ state, dir, fast, slow, draw, capture, interval = 700 }) {
  let closed = false;
  let watcher;
  let batch;
  const tick = serializeRefresh(async () => {
    if (closed) return;
    await fast();
    if (closed) return;
    if (state.activity?.log?.loading || (state.area5Tab === 3 && state.timeline?.loading)) {
      if (!batch) batch = setImmediate(() => {
        batch = null;
        tick();
      });
    } else draw();
  });
  const heavy = async () => {
    if (closed) return;
    await slow();
    if (!closed) draw();
  };
  const timers = [setInterval(tick, interval), setInterval(heavy, 5000)];
  if (capture) timers.push(setInterval(capture, 250));
  if (dir) {
    try {
      watcher = watch(dir, tick);
      watcher.on('error', () => watcher.close());
    } catch { /* Polling covers missing runtime directories. */ }
  }
  tick();
  void heavy();
  return () => {
    closed = true;
    for (const timer of timers) clearInterval(timer);
    clearImmediate(batch);
    watcher?.close();
    state.historyJob?.abort();
    state.activity = state.timeline = state.turnIndex = null;
  };
}
