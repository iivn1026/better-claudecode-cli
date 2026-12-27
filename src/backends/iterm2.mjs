import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { copyToClipboard } from './clipboard.mjs';

function shQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

export function isIterm2(env = process.env) {
  return process.platform === 'darwin' && env.TERM_PROGRAM === 'iTerm.app';
}

export function launchIterm2({ binPath, sessionId, cwd, claudeArgs = [] }) {
  const nodeBin = process.execPath;
  const sidebarCmd = [shQuote(nodeBin), shQuote(binPath), 'sidebar', '--session', shQuote(sessionId),
    '--cwd', shQuote(cwd), '--backend', 'iterm2', '--unfocused'].join(' ');

  const script = `
on run argv
  set sidebarCmd to item 1 of argv
  tell application "iTerm"
    set leftSess to current session of current window
    set leftId to unique ID of leftSess
    tell leftSess to set rightSess to (split vertically with default profile)
    tell rightSess to write text (sidebarCmd & " --left-target " & quoted form of leftId)
    tell leftSess to select
    return leftId
  end tell
end run
`;
  const leftId = execFileSync('osascript', ['-e', script, sidebarCmd], { encoding: 'utf8' }).trim();
  // Launch directly so the left pane retains the invoking shell's PATH and arguments.
  execFileSync(nodeBin, [
    binPath, 'run', '--session', sessionId, '--cwd', cwd, '--backend', 'iterm2',
    '--left-target', leftId, ...(claudeArgs.length ? ['--', ...claudeArgs] : []),
  ], { stdio: 'inherit' });
}

export function sendInputToIterm2Left(text, leftTarget) {
  if (!leftTarget) return copyToClipboard(text) ? 'copied' : 'failed';
  const script = `
tell application "iTerm"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if unique ID of s is ${JSON.stringify(leftTarget)} then
          tell s to write text ${JSON.stringify(text)} newline NO
          return "ok"
        end if
      end repeat
    end repeat
  end repeat
end tell
`;
  const res = spawnSync('osascript', ['-e', script], { encoding: 'utf8', timeout: 2500 });
  if (!res.error && res.status === 0 && (res.stdout || '').includes('ok')) return 'sent';
  return copyToClipboard(text) ? 'copied' : 'failed';
}

export function focusIterm2Left(leftTarget) {
  if (!leftTarget) return;
  const script = `
tell application "iTerm"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if unique ID of s is ${JSON.stringify(leftTarget)} then
          select s
          return
        end if
      end repeat
    end repeat
  end repeat
end tell
`;
  spawnSync('osascript', ['-e', script], { stdio: 'ignore', timeout: 2000 });
}

const runHelper = promisify(execFile);
const dotColors = { working: '#ffcc00', done: '#00d75f', error: '#ff453a', idle: '' };

// Address the outer terminal, never the currently selected tab or the private tmux pane.
export function createTabStatus(env = process.env) {
  if (!isIterm2(env)) return null;
  const session = (env.ITERM_SESSION_ID || env.TERM_SESSION_ID || '').split(':').pop();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session)) return null;
  const binary = [
    join(env.HOME || homedir(), '.config/iterm2/it2'),
    '/Applications/iTerm.app/Contents/Resources/utilities/it2',
  ].find(path => existsSync(path));
  if (!binary) return null;

  let desired = 'idle';
  let sentColor = dotColors.idle;
  let dim = false;
  let pulse;
  const options = { timeout: 1000, killSignal: 'SIGKILL' };
  let pending;
  let closed = false;

  const desiredColor = () => dim ? '#926b00' : dotColors[desired];

  function flush() {
    const color = desiredColor();
    if (pending || sentColor === color) return pending;
    sentColor = color;
    const status = desired;
    pending = runHelper(binary, [
      'set-status', '--session', session, '--status', status,
      '--dot-color', color, '--text-color', dotColors[status], '--detail', '',
      '--turn-open', String(status === 'working'), '--progress', 'stopped',
    ], options).then(() => {
      if (!closed && desired === 'working' && status === desired && color === desiredColor()) {
        pulse = setTimeout(() => {
          dim = !dim;
          flush();
        }, 650).unref();
      }
    }, () => {
      // Do not repeatedly launch a missing or unauthorized helper.
      dim = false;
      sentColor = dotColors[status];
    }).then(() => {
      pending = undefined;
      return flush();
    });
    return pending;
  }

  function update(status) {
    if (closed || desired === status) return pending;
    clearTimeout(pulse);
    dim = false;
    desired = status;
    return flush();
  }

  return {
    update,
    async isTabVisible() {
      // Losing focus to another app or a split pane can leave this tab visible.
      const readId = async name => {
        const { stdout } = await runHelper(binary, ['session', 'get-var', name, '--session', session], options);
        return stdout.trim();
      };
      try {
        const [own, selected] = await Promise.all([readId('tab.id'), readId('tab.window.currentTab.id')]);
        return /^\d+$/.test(own) && own === selected;
      } catch {
        return false;
      }
    },
    close() {
      const finalUpdate = update('idle');
      closed = true;
      return finalUpdate;
    },
  };
}
