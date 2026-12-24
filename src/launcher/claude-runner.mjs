import { readTurnUsage } from '../data/turn-usage.mjs';
import { randomUUID } from 'node:crypto';
import { activityHooks } from '../data/activity.mjs';
import { spawn } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureDir, getRuntimeDir, readJsonSafe, writeJsonAtomic } from '../core/paths.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_BIN_PATH = join(__dirname, '..', '..', 'bin', 'better-claudecode-cli.mjs');

// Claude executes the status command through a shell.
function shellPath(value) {
  if (process.platform === 'win32') return '"' + value.replaceAll('\\', '/') + '"';
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function sessionArgs(args, runtimeDir, silent) {
  if (args.some(arg => arg === '--settings' || arg.startsWith('--settings='))) return args;
  const path = join(runtimeDir, 'session-settings.json');
  const command = [shellPath(process.execPath), shellPath(DEFAULT_BIN_PATH), 'statusline'];
  if (silent) command.push('--silent');
  const hook = [process.execPath, join(__dirname, 'activity-hook.mjs')].map(shellPath).join(' ');
  writeJsonAtomic(path, {
    statusLine: { type: 'command', command: command.join(' '), refreshInterval: 60 },
    hooks: activityHooks(hook),
  });
  return ['--settings', path, ...args];
}

export function buildRestartArgs(control) {
  if (!control.targetDir || !existsSync(control.targetDir)) return null;
  const cwd = resolve(control.targetDir);
  if (control.action === 'reload_cd') return { cwd, args: [] };
  if (control.action === 'resume_session' && control.conversationId) {
    return { cwd, args: ['--resume', control.conversationId] };
  }
  return null;
}

export async function runClaudeRunner({
  sessionId = 'default',
  initialCwd = process.cwd(),
  initialArgs = [],
  backend = 'standalone',
  leftTarget = '',
  silentStatusLine = false,
  env = process.env,
} = {}) {
  const runtimeDir = getRuntimeDir(sessionId, env);
  ensureDir(runtimeDir);
  const controlPath = join(runtimeDir, 'control.json');
  const statePath = join(runtimeDir, 'runner-state.json');

  let cwd = resolve(initialCwd);
  let args = [...initialArgs];
  const executable = 'claude';
  let activityFile;
  let child = null;
  let lastSeq = 0;
  let restarting = false;
  let exiting = false;
  let finish;
  const finished = new Promise(resolveExit => { finish = resolveExit; });

  const existingCtrl = readJsonSafe(controlPath, null);
  if (existingCtrl && typeof existingCtrl.seq === 'number') {
    lastSeq = existingCtrl.seq;
  }

  const writeState = (running, ended = false) => {
    try {
      writeJsonAtomic(statePath, {
        sessionId,
        activityFile,
        controlSeq: lastSeq,
        cwd,
        pid: child?.pid ?? null,
        running,
        ended,
        backend,
        leftTarget,
        updatedAt: Date.now(),
      });
    } catch {}
  };

  const checkControl = () => {
    if (restarting || exiting) return;
    const ctrl = readJsonSafe(controlPath, null);
    if (!ctrl || typeof ctrl.seq !== 'number' || ctrl.seq <= lastSeq) return;
    lastSeq = ctrl.seq;

    const next = buildRestartArgs(ctrl);
    if (!next) return;

    restarting = true;
    if (next.cwd && existsSync(next.cwd)) cwd = next.cwd;
    args = next.args;

    if (child && !child.killed) {
      const previous = child;
      const timeout = setTimeout(() => {
        if (previous.exitCode === null && previous.signalCode === null) {
          previous.kill('SIGKILL');
        }
      }, 1500);
      timeout.unref();
      previous.once('exit', () => clearTimeout(timeout));
      previous.kill('SIGTERM');
    } else {
      restarting = false;
      spawnChild();
    }
  };

  let usageTimer;
  let lastStop;
  const checkSession = () => {
    checkControl();
    if (!activityFile || restarting || exiting) return;
    const file = join(runtimeDir, activityFile + '.turn.json');
    const turn = readJsonSafe(file);
    if (!turn?.stoppedAt || turn.stoppedAt === lastStop) return;
    lastStop = turn.stoppedAt;
    clearTimeout(usageTimer);
    // A status callback can run before CC Switch commits its final stream row.
    usageTimer = setTimeout(() => {
      if (readJsonSafe(file)?.stoppedAt !== turn.stoppedAt) return;
      const usage = readTurnUsage(turn.id, turn);
      if (!usage) return;
      try { writeJsonAtomic(join(runtimeDir, 'turn-summary.json'), { ...turn, usage }); } catch {}
    }, 1500);
    usageTimer.unref();
  };

  const poll = setInterval(checkSession, 300);
  poll.unref();

  let watcher = null;
  try {
    watcher = watch(runtimeDir, (_event, filename) => {
      if (filename === 'control.json') checkControl();
    });
  } catch {}

  const cleanup = () => {
    clearTimeout(usageTimer);
    clearInterval(poll);
    try { watcher?.close(); } catch {}
    finish();
  };

  const spawnChild = () => {
    clearTimeout(usageTimer);
    lastStop = null;
    activityFile = 'activity-' + randomUUID() + '.jsonl';
    const finalArgs = sessionArgs(args, runtimeDir, silentStatusLine);
    writeJsonAtomic(join(runtimeDir, 'telemetry.json'), {});
    const childEnv = { ...env };
    delete childEnv.BETTER_CLAUDE_USAGE_KEY;
    child = spawn(executable, finalArgs, {
      cwd,
      stdio: 'inherit',
      env: {
        ...childEnv,
        BCC_ACTIVITY_FILE: join(runtimeDir, activityFile),
        BCC_INSIDE: '1',
        BCC_SESSION: sessionId,
        BCC_RUNTIME_DIR: runtimeDir,
        BCC_BACKEND: backend,
        BCC_LEFT_TARGET: leftTarget,
      },
    });
    writeState(true, false);

    child.on('error', err => {
      cleanup();
      writeState(false, true);
      process.stderr.write(`better-claudecode-cli: failed to launch '${executable}': ${err.message}\n`);
      process.exitCode = 1;
    });

    child.on('exit', (code, signal) => {
      if (restarting && !exiting) {
        restarting = false;
        spawnChild();
        return;
      }
      cleanup();
      writeState(false, true);
      if (signal && signal !== 'SIGTERM') {
        process.exitCode = 1;
      } else {
        process.exitCode = typeof code === 'number' ? code : 0;
      }
    });
  };

  const interrupt = () => {
    if (!child) {
      exiting = true;
      cleanup();
      writeState(false, true);
      process.exit(0);
    }
  };
  process.on('SIGINT', interrupt);

  const stop = () => {
    if (exiting) return;
    exiting = true;
    cleanup();
    if (child && !child.killed) {
      try { child.kill('SIGTERM'); } catch {}
    }
    writeState(false, true);
  };
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);

  spawnChild();
  await finished;
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', stop);
  process.off('SIGHUP', stop);
}
