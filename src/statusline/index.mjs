import { readTurnUsage } from '../data/turn-usage.mjs';
import { join, resolve } from 'node:path';
import { getConfigDir, readJsonSafe, getRuntimeDir, writeJsonAtomic } from '../core/paths.mjs';
import { loadConfig } from '../core/config.mjs';
import { getTheme, colorAllowed } from '../core/themes.mjs';
import { cleanInlineText, displayWidth, padRightWidth, renderMiniBar, truncateWidth } from '../core/text.mjs';
import { claudeQuotas, usesRelay } from '../data/claude.mjs';

const VALID_STATES = new Set(['idle', 'thinking', 'working', 'tool_use', 'initializing']);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const posNum = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const tok = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);

export function computeCacheRate({ input, cacheRead, cacheWrite }) {
  if (input === null || cacheRead === null) return null;
  const total = input + cacheRead + (cacheWrite || 0);
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  return (cacheRead / total) * 100;
}

export function normalizeStatusPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid statusLine payload');
  }
  const context = obj(payload.context_window);
  const usage = obj(context.current_usage ?? payload.usage);
  const model = typeof payload.model === 'string' ? { id: payload.model } : obj(payload.model);
  const cost = obj(payload.cost);

  const used = posNum(context.used_percentage);
  const remaining = posNum(context.remaining_percentage);
  const relay = /deepseek/i.test(model.id || model.display_name || '');
  const quotas = relay ? [] : claudeQuotas(payload.rate_limits);
  const cached = tok(usage.cache_read_input_tokens ?? usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens);
  const input = tok(usage.input_tokens ?? usage.prompt_cache_miss_tokens);
  const prompt = tok(usage.prompt_tokens);
  const current = {
    input: input ?? (prompt !== null && cached !== null ? Math.max(0, prompt - cached) : prompt),
    output: tok(usage.output_tokens),
    cacheRead: cached,
    cacheWrite: tok(usage.cache_creation_input_tokens),
  };

  const capacity = tok(context.context_window_size ?? payload.context_window_size);
  const currentTokens = (current.input || 0) + (cached || 0) + (current.cacheWrite || 0);
  const derived = capacity && currentTokens ? Math.min(100, currentTokens * 100 / capacity) : null;
  const apiMs = posNum(cost.total_api_duration_ms);
  const output = tok(context.total_output_tokens ?? usage.completion_tokens);
  return {
    relay,
    tps: apiMs && output ? output * 1000 / apiMs : null,
    conversationId: cleanInlineText(payload.conversation_id || payload.session_id || '', 128) || null,
    model: cleanInlineText(model.display_name || model.id || '', 64) || null,
    effort: /^(low|medium|high|xhigh|max)$/.test(payload.effort?.level)
      ? payload.effort.level.replace(/^./, c => c.toUpperCase()) : '',
    modelId: cleanInlineText(model.id || '', 64) || null,
    state: VALID_STATES.has(payload.agent_state) ? payload.agent_state : null,
    width: Number.isInteger(payload.terminal_width) && payload.terminal_width > 0
      ? Math.min(500, payload.terminal_width)
      : 80,
    context: {
      usedPercentage: used ?? (remaining !== null && remaining <= 100 ? Math.max(0, 100 - remaining) : derived),
      capacity: capacity || null,
    },
    totals: {
      input: tok(context.total_input_tokens ?? usage.prompt_tokens),
      output,
    },
    inputTokens: current.input,
    outputTokens: current.output,
    cacheReadTokens: current.cacheRead,
    cacheCreationTokens: current.cacheWrite,
    requestCacheRate: computeCacheRate(current),
    cost: {
      usd: posNum(cost.total_cost_usd),
      estimated: true,
    },
    quotas,
  };
}

export function shortModelName(name) {
  if (!name) return 'Model?';
  return name
    .replace(/^Anthropic\s+/i, '')
    .replace(/\s*\(High\)/i, '·H')
    .replace(/\s*\(Medium\)/i, '·M')
    .replace(/\s*\(Low\)/i, '·L')
    .replace(/\s*\(XHigh\)/i, '·XH')
    .trim();
}

export function formatCountdown(quota, now = Date.now()) {
  const sec = typeof quota?.resetTime === 'number' && Number.isFinite(quota.resetTime)
    ? Math.max(0, (quota.resetTime - now) / 1000)
    : (typeof quota?.resetInSeconds === 'number' && Number.isFinite(quota.resetInSeconds) ? quota.resetInSeconds : null);
  if (sec === null) return '';
  if (sec < 60) return '<1m';
  if (sec < 3600) return `${Math.ceil(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h${Math.floor((sec % 3600) / 60)}m`;
  const days = Math.floor(sec / 86400);
  const hrs = Math.floor((sec % 86400) / 3600);
  return hrs > 0 ? `${days}d${hrs}h` : `${days}d`;
}

function quotaShortLabel(id, language) {
  if (id.endsWith('-5h')) return '5h';
  if (id.endsWith('-weekly')) return language === 'en' ? 'Wk' : '周';
  return id.slice(0, 6);
}

function stateDot(state, theme) {
  if (state === 'thinking' || state === 'working') return theme.ok('●');
  if (state === 'tool_use') return theme.warn('◆');
  if (state === 'initializing') return theme.accent('○');
  return theme.muted('●');
}

function colorPct(value, theme, invert = false) {
  if (value === null || value === undefined) return theme.muted('--');
  const txt = `${Number(value.toFixed(0))}%`;
  if (invert) {
    // Remaining quota: high is good
    return value >= 60 ? theme.ok(txt) : value >= 25 ? theme.warn(txt) : theme.err(txt);
  }
  // Usage (ctx): low is good
  return value < 60 ? theme.ok(txt) : value < 85 ? theme.warn(txt) : theme.err(txt);
}

/**
 * Dedicated Area 3 quota reset countdown row.
 */
export function buildQuotaCountdownRow(metrics, maxWidth, theme, now = Date.now(), language = 'zh') {
  if (metrics.relay) return '';
  const quotas = metrics.quotas || [];
  if (!quotas.length) {
    return theme.muted(truncateWidth(language === 'en' ? 'Quota unavailable' : '暂无额度数据', maxWidth));
  }
  const segments = quotas.map(q => {
    const label = quotaShortLabel(q.id, language);
    const countdown = formatCountdown(q, now);
    const value = theme.muted(label + ' ') + colorPct(q.remaining, theme, true);
    return { value, reset: countdown ? theme.muted(' ' + countdown + '↻') : '' };
  });
  const full = segments.map(q => q.value + q.reset);
  const wide = full.join(theme.muted(' │ '));
  if (displayWidth(wide) <= maxWidth) return wide;
  const compact = full.join(' ');
  if (displayWidth(compact) <= maxWidth) return compact;
  return truncateWidth(segments.map(q => q.value).join(' '), maxWidth);
}

export function buildKeybindingHint(backend = 'default', maxWidth = 80, theme = getTheme('tokyo-night', false), language = 'zh') {
  const en = language === 'en';
  const framed = backend === 'framed';
  const iterm = backend === 'iterm2';
  const keys = [
    ...(iterm ? [['Cmd+]', en ? 'Sidebar' : '右栏']] : []),
    ['F3', en ? 'Focus' : '切窗'],
    [framed ? '←→' : '1-5', en ? 'Tabs' : '切页'],
    ['Ctrl+G', en ? 'Dir' : '目录'],
    ...(framed ? [['F4', en ? 'Settings' : '设置'], ['F6', en ? 'Commands' : '命令']] : []),
    ['Esc', en ? 'Chat' : '对话'],
  ];
  const wide = keys.map(([key, label]) => `${theme.keycap('[' + key + ']')} ${label}`).join('  ');
  if (displayWidth(wide) <= maxWidth) return wide;
  const short = keys.map(([key, label]) => theme.keycap(key) + ' ' + label).join(' ');
  if (displayWidth(short) <= maxWidth) return short;
  return truncateWidth(keys.map(([key, label]) => theme.keycap(key) + label).join(' '), maxWidth);
}

export function buildMetricsRow(metrics, stats, maxWidth, theme, now = Date.now(), { includeQuotas = true, language = 'zh' } = {}) {
  const dot = stateDot(metrics.state, theme);
  const model = theme.titleActive(shortModelName(metrics.model));
  const ctxPct = metrics.context?.usedPercentage ?? null;
  const cachePct = stats?.sessionCacheRate ?? metrics.requestCacheRate ?? null;
  const tps = stats?.tps ?? metrics.tps ?? null;
  const qList = includeQuotas && !metrics.relay ? metrics.quotas || [] : [];

  const bar = ctxPct !== null ? ` ${renderMiniBar(ctxPct, 5, theme)}` : '';
  const ctxValue = (metrics.context?.estimated ? '~' : '') + colorPct(ctxPct, theme);
  const ctxSeg = theme.muted(language === 'en' ? 'Ctx ' : '上下文 ') + ctxValue;
  const hitValue = cachePct == null ? theme.muted('--') : theme.text(`${cachePct.toFixed(0)}%`);
  const cacheSeg = theme.muted(language === 'en' ? 'Hit ' : '缓存 ') + hitValue;
  const ctxShort = theme.muted('C:') + ctxValue;
  const cacheShort = theme.muted('H:') + hitValue;
  const tpsSeg = `${theme.muted('TPS ')}${tps !== null ? theme.accent(tps.toFixed(1)) : theme.muted('--')}`;
  const tpsShort = tps !== null ? theme.accent(`${tps.toFixed(0)}t/s`) : theme.muted('--');

  const quotaSegs = qList.map(q => {
    const lbl = quotaShortLabel(q.id, language);
    const cd = formatCountdown(q, now);
    return `${theme.muted(lbl + ' ')}${colorPct(q.remaining, theme, true)}${cd ? theme.muted(' ' + cd + '↻') : ''}`;
  });
  const quotaShortSegs = qList.map(q => `${theme.muted(quotaShortLabel(q.id, language) + ' ')}${colorPct(q.remaining, theme, true)}`);
  const div = theme.muted(' │ ');
  const candidates = includeQuotas
    ? [
        [`${dot} ${model}`, ctxSeg + bar, cacheSeg, ...quotaSegs, tpsSeg].join(div),
        [`${dot} ${model}`, ctxSeg, cacheSeg, ...quotaShortSegs, tpsSeg].join(' '),
        [ctxSeg, cacheSeg, ...quotaShortSegs, tpsSeg].join(' '),
        [`${dot} ${model}`, ctxShort, cacheShort, ...quotaShortSegs, tpsShort].join(div),
        [`${dot} ${model}`, ctxShort, cacheShort, ...(quotaShortSegs[0] ? [quotaShortSegs[0]] : [])].join(theme.muted(' ')),
        [`${dot} ${model}`, ctxShort].join(' '),
      ]
    : [
        [`${dot} ${model}`, ctxSeg + bar, cacheSeg, tpsSeg].join(div),
        [`${dot} ${model}`, ctxSeg, cacheSeg, tpsSeg].join(' '),
        [ctxSeg, cacheSeg, tpsSeg].join(' '),
        [`${dot} ${model}`, ctxShort, cacheShort, tpsShort].join(div),
        [`${dot} ${model}`, ctxShort].join(' '),
      ];

  for (const c of candidates) {
    if (displayWidth(c) <= maxWidth) return c;
  }
  return truncateWidth(candidates[candidates.length - 1], maxWidth);
}

/**
 * Render Area 3 as an independent pure rounded card:
 *   1: ╭─────────────────────────────────╮
 *   2: │ metrics row                     │
 *   3: │ quota reset countdown row       │  (when showResetRow)
 *   4: │ clear Chinese keybinding hints  │  (when showKeyHintRow)
 *   5: ╰─────────────────────────────────╯
 */
export function renderStatusLine(metrics, options = {}) {
  const {
    language = 'zh',
    themeName = 'tokyo-night',
    color = true,
    style = 'card',
    width = metrics.width || 80,
    backend = process.env.BCC_BACKEND || 'default',
    stats = null,
    now = Date.now(),
    showResetRow = true,
    showKeyHintRow = true,
  } = options;

  const w = Math.max(24, Math.min(500, Math.floor(width)));
  const theme = getTheme(themeName, color);
  const useCompact = style === 'compact' || w < 52;

  if (useCompact) {
    const inner = Math.max(10, w - 4);
    const row1 = padRightWidth(buildMetricsRow(metrics, stats, inner, theme, now, { includeQuotas: true, language }), inner);
    const line1 = `${theme.borderUnified('╭')} ${row1} ${theme.borderUnified('╮')}`;
    if (!showKeyHintRow) return line1;
    const line2 = truncateWidth(buildKeybindingHint(backend, w, theme, language), w);
    return `${line1}\n${line2}`;
  }

  const inner = Math.max(12, w - 4);
  const topLine = `${theme.borderUnified('╭' + '─'.repeat(Math.max(0, w - 2)) + '╮')}`;
  const rows = [
    padRightWidth(buildMetricsRow(metrics, stats, inner, theme, now, { includeQuotas: !showResetRow, language }), inner),
  ];
  if (showResetRow && !metrics.relay) {
    rows.push(padRightWidth(buildQuotaCountdownRow(metrics, inner, theme, now, language), inner));
  }
  if (showKeyHintRow) {
    rows.push(padRightWidth(buildKeybindingHint(backend, inner, theme, language), inner));
  }
  const contentLines = rows.map(r => `${theme.borderUnified('│')} ${r} ${theme.borderUnified('│')}`);
  const bottomLine = `${theme.borderUnified('╰' + '─'.repeat(Math.max(0, w - 2)) + '╯')}`;

  return [topLine, ...contentLines, bottomLine].join('\n');
}

export function previewPayload() {
  return {
    session_id: 'demo-preview-session',
    model: { id: 'claude-sonnet', display_name: 'Claude Sonnet' },
    agent_state: 'working',
    terminal_width: 96,
    context_window: {
      used_percentage: 38.4,
      context_window_size: 1_048_576,
      total_input_tokens: 92_400,
      total_output_tokens: 18_600,
      current_usage: {
        input_tokens: 24_000,
        output_tokens: 480,
        cache_read_input_tokens: 58_000,
        cache_creation_input_tokens: 0,
      },
    },
    rate_limits: {
      five_hour: { used_percentage: 22, resets_at: Date.now() / 1000 + 8100 },
      seven_day: { used_percentage: 9, resets_at: Date.now() / 1000 + 432000 },
    },
    cost: { total_cost_usd: 0.28, total_api_duration_ms: 300000 },
  };
}

function readStdinText(maxBytes = 256 * 1024) {
  return new Promise(resolve => {
    const chunks = [];
    let total = 0;
    const timer = setTimeout(() => {
      process.stdin.removeAllListeners();
      resolve(Buffer.concat(chunks).toString('utf8'));
    }, 1500);
    process.stdin.on('data', chunk => {
      total += chunk.length;
      if (total <= maxBytes) chunks.push(chunk);
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      resolve('');
    });
  });
}

export function readTelemetry(runtimeDir) {
  const telemetry = readJsonSafe(join(runtimeDir, 'telemetry.json'), {});
  const summary = readJsonSafe(join(runtimeDir, 'turn-summary.json'));
  if (summary && summary.id === telemetry.conversationId && summary.started === telemetry.turnStarted
      && summary.usage?.turnRequests >= (telemetry.turnRequests || 0)) {
    Object.assign(telemetry, summary.usage);
  }
  return telemetry;
}

export async function runStatusLineCli(argv = [], env = process.env) {
  let preview = false;
  let forceNoColor = false;
  let silent = false;
  let widthOverride = null;
  let themeOverride = null;
  let styleOverride = null;
  let backendOverride = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--preview') preview = true;
    else if (arg === '--no-color') forceNoColor = true;
    else if (arg === '--silent') silent = true;
    else if (arg === '--width') widthOverride = Number(argv[++i]);
    else if (arg === '--theme') themeOverride = argv[++i];
    else if (arg === '--style') styleOverride = argv[++i];
    else if (arg === '--backend') backendOverride = argv[++i];
  }

  const cfg = loadConfig(env);
  const color = colorAllowed(env, forceNoColor);
  const themeName = themeOverride || cfg.theme;
  const style = styleOverride || cfg.statusLineStyle;
  const backend = backendOverride || env.BCC_BACKEND || cfg.preferredBackend;

  try {
    const rawPayload = preview ? previewPayload() : JSON.parse(await readStdinText() || '{}');
    const metrics = normalizeStatusPayload(rawPayload);
    const columns = Number(env.COLUMNS);
    const width = widthOverride || (columns > 28 ? columns - 4 : metrics.width);
    if (!preview) metrics.relay ||= usesRelay(env);
    if (!preview && env.BCC_RUNTIME_DIR) {
      const dir = getRuntimeDir(null, env);
      if (metrics.relay) metrics.quotas = [];
      // Capture native session totals before turn-scoped proxy metrics replace them.
      const cwd = rawPayload.workspace?.project_dir || rawPayload.cwd;
      const id = metrics.conversationId;
      if (id && /^[\w-]+$/.test(id) && typeof cwd === 'string' && cwd) {
        const path = join(getConfigDir(env), 'usage', id + '.json');
        const saved = readJsonSafe(path, {});
        const old = saved?.cwd === resolve(cwd) ? saved : {};
        const cumulative = (value, prior) => value == null ? prior : Math.max(value, prior ?? 0);
        const snapshot = { cwd: resolve(cwd), context_window: {
          total_input_tokens: cumulative(tok(rawPayload.context_window?.total_input_tokens), old.context_window?.total_input_tokens),
          total_output_tokens: cumulative(tok(rawPayload.context_window?.total_output_tokens), old.context_window?.total_output_tokens),
        }, cost: { total_cost_usd: metrics.relay ? null : cumulative(metrics.cost.usd, old.cost?.total_cost_usd) } };
        try { writeJsonAtomic(path, snapshot); } catch { /* Optional history. */ }
      }
      if (env.BCC_ACTIVITY_FILE) {
        const turn = readJsonSafe(env.BCC_ACTIVITY_FILE + '.turn.json');
        const usage = readTurnUsage(metrics.conversationId, turn);
        if (turn?.id === metrics.conversationId) metrics.turnStarted = turn.started;
        if (usage) Object.assign(metrics, usage);
      }
      if (typeof rawPayload.transcript_path === 'string') metrics.transcriptPath = rawPayload.transcript_path;
      writeJsonAtomic(join(dir, 'telemetry.json'), { ...metrics, updatedAt: Date.now() });
    }

    if (silent) {
      process.stdout.write('\n');
      return;
    }

    process.stdout.write(renderStatusLine(metrics, {
      themeName,
      color,
      style,
      width,
      backend,
      stats: { tps: metrics.tps, sessionCacheRate: metrics.sessionCacheRate ?? metrics.requestCacheRate },
      language: cfg.language,
      showResetRow: cfg.showResetRow,
      showKeyHintRow: cfg.showKeyHintRow,
    }) + '\n');
  } catch {
    if (silent) {
      process.stdout.write('\n');
      return;
    }
    const fallback = normalizeStatusPayload({ model: { display_name: 'claude' }, agent_state: 'idle', terminal_width: 80 });
    process.stdout.write(renderStatusLine(fallback, {
      themeName,
      color,
      style,
      width: widthOverride || 80,
      backend,
      language: cfg.language,
      showResetRow: cfg.showResetRow,
      showKeyHintRow: cfg.showKeyHintRow,
    }) + '\n');
  }
}
