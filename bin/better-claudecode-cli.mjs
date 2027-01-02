#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig } from '../src/core/config.mjs';
import { isValidTheme, themeNames } from '../src/core/themes.mjs';
import { detectBestBackend, launchBackend } from '../src/backends/index.mjs';
import { handleTmuxCycle, hasTmux } from '../src/backends/tmux.mjs';
import { runStatusLineCli } from '../src/statusline/index.mjs';
import { usesRelay } from '../src/data/claude.mjs';
import { runClaudeRunner } from '../src/launcher/claude-runner.mjs';
import { runSidebarCli } from '../src/tui/sidebar.mjs';
import { runFramedNativeCli } from '../src/tui/framed-native.mjs';
import { needsNativeCli, shellProfiles, installShellHook, uninstallShellHook } from '../src/install/shell.mjs';

const BIN_PATH = fileURLToPath(import.meta.url);
const VERSION = '0.2.0';
const HELP = `better-claudecode-cli — Claude Code with project and session panels

  better-claudecode-cli [options] [-- Claude arguments...]
  better-claudecode-cli install       Enable interactive claude in the current shell profile
  better-claudecode-cli uninstall     Restore the original command in new shells
  better-claudecode-cli doctor        Check Node, Claude Code and terminal backend
  better-claudecode-cli language [en|zh]
  better-claudecode-cli theme [name]

  --backend auto|tmux|iterm2|wezterm|wt|standalone
  --split                            Use separate terminal panes
  --demo --snapshot --no-color       Preview without opening a session

  F3 or Ctrl+]   Cycle focus      F4   Settings      Ctrl+G   Directory menu
`;

function parseFlags(args) {
  const opts = { rest: [] };
  let afterDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (afterDash) { opts.rest.push(a); continue; }
    if (a === '--') { afterDash = true; continue; }
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--version' || a === '-v') opts.version = true;
    else if (a === '--split') opts.split = true;
    else if (a === '--silent') opts.silent = true;
    else if (a === '--silent-statusline') opts.silentStatusLine = true;
    else if (a === '--demo') opts.demo = true;
    else if (a === '--snapshot') opts.snapshot = true;
    else if (a === '--unfocused') opts.unfocused = true;
    else if (a === '--no-color') opts.noColor = true;
    else if (a === '--preview') opts.preview = true;
    else if (a === '--backend') opts.backend = args[++i];
    else if (a === '--session') opts.session = args[++i];
    else if (a === '--cwd') opts.cwd = args[++i];
    else if (a === '--left-target') opts.leftTarget = args[++i];
    else if (a === '--theme') opts.theme = args[++i];
    else if (a === '--style') opts.style = args[++i];
    else if (a === '--width') opts.width = Number(args[++i]);
    else if (a === '--height') opts.height = Number(args[++i]);
    else if (a === '--focus') opts.focus = Number(args[++i]);
    else opts.rest.push(a);
  }
  return opts;
}

const rawArgs = process.argv.slice(2);
const commands = ['run', 'sidebar', 'statusline', '_tmux-cycle', 'install', 'uninstall', 'doctor', 'language', 'theme'];
const sub = commands.includes(rawArgs[0]) ? rawArgs[0] : 'launch';
const subArgs = sub === 'launch' ? rawArgs : rawArgs.slice(1);
const opts = sub === 'launch' && subArgs[0] === '--raw' ? { rest: subArgs } : parseFlags(subArgs);
if (opts.version) {
  process.stdout.write(`better-claudecode-cli ${VERSION}\n`);
  process.exit(0);
}
if (opts.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

const cfg = loadConfig();
if (sub === 'launch' && !opts.demo && !opts.snapshot && !opts.split && !opts.backend) {
  const raw = opts.rest[0] === '--raw';
  const direct = raw || !process.stdin.isTTY || !process.stdout.isTTY
    || needsNativeCli(opts.rest);
  if (direct) {
    const result = spawnSync('claude', raw ? opts.rest.slice(1) : opts.rest, { stdio: 'inherit' });
    if (result.error) console.error(result.error.message);
    process.exit(result.status ?? 1);
  }
}

if (sub === '_tmux-cycle') {
  const [runtimeDir, tmuxSession, leftPaneId, rightPaneId] = opts.rest;
  handleTmuxCycle({ runtimeDir, tmuxSession, leftPaneId, rightPaneId });
} else if (sub === 'statusline') {
  const slArgs = [];
  if (opts.preview) slArgs.push('--preview');
  if (opts.noColor) slArgs.push('--no-color');
  if (opts.silent) slArgs.push('--silent');
  if (opts.width) slArgs.push('--width', String(opts.width));
  if (opts.theme) slArgs.push('--theme', opts.theme);
  if (opts.style) slArgs.push('--style', opts.style);
  if (opts.backend) slArgs.push('--backend', opts.backend);
  await runStatusLineCli(slArgs);
} else if (sub === 'run') {
  await runClaudeRunner({
    sessionId: opts.session || process.env.BCC_SESSION || randomUUID().slice(0, 8),
    initialCwd: resolve(opts.cwd || process.cwd()),
    initialArgs: opts.rest,
    backend: opts.backend || process.env.BCC_BACKEND || 'standalone',
    leftTarget: opts.leftTarget || process.env.BCC_LEFT_TARGET || '',
    silentStatusLine: Boolean(opts.silentStatusLine),
  });
} else if (sub === 'sidebar') {
  await runSidebarCli({
    sessionId: opts.session || process.env.BCC_SESSION || 'default',
    cwd: resolve(opts.cwd || process.cwd()),
    backend: opts.backend || process.env.BCC_BACKEND || 'standalone',
    leftTarget: opts.leftTarget || process.env.BCC_LEFT_TARGET || '',
    demo: Boolean(opts.demo),
    snapshot: Boolean(opts.snapshot),
    unfocused: Boolean(opts.unfocused),
    noColor: Boolean(opts.noColor),
    width: opts.width || null,
    height: opts.height || null,
    focusArea: opts.focus === 5 ? 5 : 4,
  });
} else if (sub === 'install' || sub === 'uninstall') {
  for (const rc of shellProfiles()) {
    if (sub === 'install') installShellHook(rc, { binPath: BIN_PATH });
    else uninstallShellHook(rc);
    process.stdout.write(rc + '\n');
  }
  process.stdout.write('Open a new terminal and run claude.\n');
} else if (sub === 'doctor') {
  const result = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 10000 });
  console.log('Provider', usesRelay() ? 'relay' : 'Anthropic');
  console.log('Node', process.version);
  console.log('Claude Code', result.status === 0 ? result.stdout.trim() : 'unavailable');
  console.log('Backend', hasTmux() ? 'framed' : detectBestBackend());
  if (result.status !== 0) process.exitCode = 1;
} else if (sub === 'language') {
  const language = opts.rest[0];
  if (!language) process.stdout.write(cfg.language + '\n');
  else if (language === 'en' || language === 'zh') saveConfig({ language });
  else {
    process.stderr.write('Expected zh or en.\n');
    process.exitCode = 1;
  }
} else if (sub === 'theme') {
  const name = opts.rest[0];
  if (!name) {
    process.stdout.write(`Current theme: ${cfg.theme}\nAvailable: ${themeNames.join(', ')}\n`);
  } else if (!isValidTheme(name)) {
    process.stderr.write(`Unknown theme '${name}'. Available: ${themeNames.join(', ')}\n`);
    process.exitCode = 1;
  } else {
    saveConfig({ theme: name });
    process.stdout.write(`Theme set to: ${name}\n`);
  }
} else if (opts.backend && !['auto', 'tmux', 'iterm2', 'wezterm', 'wt', 'standalone'].includes(opts.backend)) {
  process.stderr.write('Unknown backend. See better-claudecode-cli --help.\n');
  process.exitCode = 1;
} else if (!opts.split && (opts.demo || opts.snapshot || ((!opts.backend || opts.backend === 'auto') && hasTmux()))) {
  await runFramedNativeCli({
    binPath: BIN_PATH,
    sessionId: opts.session || randomUUID().slice(0, 8),
    cwd: resolve(opts.cwd || process.cwd()),
    claudeArgs: opts.rest,
    demo: Boolean(opts.demo),
    snapshot: Boolean(opts.snapshot),
    noColor: Boolean(opts.noColor),
    width: opts.width || null,
    height: opts.height || null,
    focusArea: [2, 4, 5].includes(opts.focus) ? opts.focus : 2,
  });
} else {
  // Fallback / explicit --split mode
  const backend = detectBestBackend(opts.backend || cfg.preferredBackend);
  const sessionId = opts.session || randomUUID().slice(0, 8);
  const cwd = resolve(opts.cwd || process.cwd());
  if (backend === 'standalone' && (!opts.backend || opts.backend === 'auto')) {
    // A plain terminal still opens a live native session with a status line.
    await runClaudeRunner({ sessionId, initialCwd: cwd, initialArgs: opts.rest });
  } else launchBackend(backend, {
    binPath: BIN_PATH,
    sessionId,
    cwd,
    claudeArgs: opts.rest,
    sidebarWidthPercent: cfg.sidebarWidthPercent,
  });
}
