import { EventEmitter } from 'node:events';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline';
import { sanitizeSessionId } from '../core/paths.mjs';
import { stripAnsi } from '../core/text.mjs';
import { resolveTmuxBin } from './tmux.mjs';

const DIVIDER_RE = /^─{10,}$/;
const TITLED_DIVIDER_RE = /^─+\s+(.+?)\s+─+$/;
const INTERACTIVE_PANEL_RE = /(^\s*(Switch Model|Select Model|Resume Conversation|Resume|Conversations|Settings|Configuration|Permissions|Agent Manager|Background Tasks|Review Artifact|Help)\b|\b(Search:|Thinking effort|Esc to cancel|Enter to select|↑\/↓)\b)/i;

function shQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

function trimTrailingEmpty(lines) {
  const out = lines.slice();
  while (out.length > 0 && stripAnsi(out[out.length - 1]).trim() === '') {
    out.pop();
  }
  return out;
}

/**
 * Pure splitter that separates native `claude` CLI output into:
 *   - chatLines  (Area 1)
 *   - inputLines (Area 2: prompt + any live Tab / slash completion dropdown!)
 *   - cursor     (mapped to Area 1 or Area 2 local coordinates)
 * Falls back to { overlay: true, fullLines } for full-screen overlays (/help, /config, startup).
 */
export function splitNativeClaudeScreen(capturedLines, cursor = { x: 0, y: 0, visible: true }) {
  let lines = Array.isArray(capturedLines) ? capturedLines : [];
  // A native resize can leave a stale copy of the first logo row above the banner.
  const header = stripAnsi(lines[0]).match(/^\s*([▀-▟]+)\s+(Claude Code v\d+\.\d+\.\d+)\s*$/);
  if (header && stripAnsi(lines[1]).trim() === header[2] &&
      stripAnsi(lines[2]).trimStart().startsWith(header[1])) {
    lines = lines.slice(1);
    cursor = { ...cursor, y: Math.max(0, cursor.y - 1) };
  }
  const dividers = [];
  for (let i = 0; i < lines.length; i++) {
    const line = stripAnsi(lines[i]).trim();
    // Claude can put the session name above the prompt, including after resume.
    const abovePrompt = TITLED_DIVIDER_RE.test(line) && /^[❯>]/.test(stripAnsi(lines[i + 1]).trimStart());
    if (DIVIDER_RE.test(line) || abovePrompt) {
      dividers.push(i);
    }
  }

  function overlay() {
    return {
      overlay: true,
      fullLines: lines,
      chatLines: lines,
      inputLines: [''],
      cursor: { area: 1, x: cursor.x || 0, y: cursor.y || 0, visible: Boolean(cursor.visible) },
    };
  }

  if (dividers.length < 2) return overlay();
  const topDiv = dividers[dividers.length - 2];
  const botDiv = dividers[dividers.length - 1];

  const chatLines = trimTrailingEmpty(lines.slice(0, topDiv));
  const promptLines = lines.slice(topDiv + 1, botDiv);
  const dropdownLines = trimTrailingEmpty(lines.slice(botDiv + 1));
  const promptText = promptLines.map(l => stripAnsi(l).trim()).join(' ').trim();

  // Detect interactive native panels (/model, /resume, /config, /permissions, /help, etc.)
  // rendered below botDiv so Box 1+2 merge cleanly instead of clipping thinking effort / history.
  const hasPanelMarker = dropdownLines.some(l => INTERACTIVE_PANEL_RE.test(stripAnsi(l)));
  const emptyPrompt = promptText === '❯' || promptText === '>' || promptText === '';
  // Only move Claude's footer. Keep slash completions and any trailing notices.
  let mode = '';
  let effort = '';
  const title = stripAnsi(lines[topDiv]).trim().match(TITLED_DIVIDER_RE)?.[1] || '';
  let ultracode = /^ultracode$/i.test(title);
  const promptTitle = ultracode ? '' : title;
  let updateFailed = false;
  let goalTime = '';
  // tmux can wrap the effort label mid-word after a terminal resize.
  for (let i = 0; i + 1 < dropdownLines.length; i++) {
    const first = stripAnsi(dropdownLines[i]);
    const second = stripAnsi(dropdownLines[i + 1]);
    if (/·\s*\/effort\s*$/i.test(first)) continue;
    if (/(?:low|medium|high|xhigh|max)\s*·\s*ultracode\s*·\s*\/effort\s*$/i.test(first + second)
        && !/^\s*[●○]?\s*(low|medium|high|xhigh|max)\s*·/i.test(second)) {
      dropdownLines[i] += dropdownLines[i + 1];
      dropdownLines[i + 1] = '';
    }
  }
  const workflowRows = [];
  let interruptible = false;
  let shellCount = 0;
  let tasksFocused = false;
  const footer = [];
  let cursorRow = 0;
  for (const [index, line] of dropdownLines.entries()) {
    if (cursor.y === botDiv + 1 + index) cursorRow = footer.length;
    const text = stripAnsi(line);
    // Native background workflow cards are rendered below the prompt divider.
    if (/^\s*[○◯●◉◌⏺◐◓◑◒]?\s*\S.*\s+[▰▱█░▒▓━─]{3,}\s*(?:[↓↑↕⇣]\s*[\d.,]+[kKmM]?(?:\s+tokens)?)?\s*$/.test(text)) {
      workflowRows.push(line.trim());
      continue;
    }
    // Claude can append the goal directly to "claude doctor" without a space.
    const goal = text.match(/(?:\s*[·│]\s*)?(?:[◎◉⦿⊚◯○]\s*|(?:^|\s+))\/goal\s+active\s*\((\d+(?:\.\d+)?[dhms](?:\s*\d+[hms])*)\)\s*$/i);
    if (goal) goalTime = goal[1];
    let rest = goal ? text.slice(0, goal.index).trimEnd() : text;
    const modeMatch = rest.match(/^\s*[⏵▶⏩»►⏸⏭›>●○\uFE0F\s]*((?:auto|plan|manual|manul) mode|accept edits|bypass permissions|dont ask|don't ask)(?:\s+on)?(?=\s|$)(?:\s*\(shift\+tab to cycle\))?/i);
    if (modeMatch) {
      mode = modeMatch[1].toLowerCase().replace(/ mode$/, '').replace(/^manul$/, 'manual')
        .replace(/\b\w/g, c => c.toUpperCase());
      rest = rest.slice(modeMatch[0].length).trim().replace(/^[·│]\s*/, '');
    }
    const interrupt = rest.match(/(?:^\s*|\s*[·│]\s*)(?:esc\s+to\s+interrupt|(?:按下?\s*)?esc\s*(?:键\s*)?(?:以|可)?(?:打断|中断))(?=\s*[·│]|\s*$|\s{2,})/i);
    if (interrupt) {
      interruptible = true;
      rest = rest.replace(interrupt[0], '').trim().replace(/^[·│]\s*/, '');
    }
    const shell = rest.match(/(?:^\s*|[·│]\s*)(\d+)\s+shells?\b/i);
    if (shell) {
      shellCount = Number(shell[1]);
      tasksFocused = /enter to view tasks/i.test(rest);
      rest = rest.replace(shell[0], '').replace(/(?:^|\s*[·│]\s*)(?:↓ to manage|enter to view tasks)/gi, '').trim();
      rest = rest.replace(/^[·│]\s*/, '');
    }
    const effortMatch = rest.match(/(?:^|\s)[●○◐◑◒◓◔◕◉⬤]?\s*(low|medium|high|xhigh|max|ultracode)(?:\s*·\s*(ultracode))?\s*·\s*\/effort\s*$/i);
    if (effortMatch) {
      const level = effortMatch[1].toLowerCase();
      ultracode ||= level === 'ultracode' || Boolean(effortMatch[2]);
      if (level !== 'ultracode') effort = level.replace(/^./, c => c.toUpperCase());
      rest = rest.slice(0, effortMatch.index).trimEnd();
    }
    const warning = rest.match(/(?:^|\s+)(?:Checking for updates(?:…|\.\.\.)?\s*)?(?:[✗✘×✕❌x]\s*)?Auto-update failed(?:\s*·\s*Run\s+claude\s+doctor)?\s*$/i);
    if (warning) {
      updateFailed = true;
      rest = rest.slice(0, warning.index).trimEnd();
    }
    const agentHint = rest.match(/^\s*←\s*for\s+(?:agents?\b|ag[a-z]*…)(?:\s*[·│]\s*)?/i);
    if (agentHint) rest = rest.slice(agentHint[0].length);
    if (!interrupt && !goal && !shell && !modeMatch && !effortMatch && !agentHint && !warning) footer.push(line);
    else if (rest.trim()) footer.push(rest.trim());
  }
  const remaining = trimTrailingEmpty(footer);
  // During output Claude may park the cursor below a recognized status footer.
  const statusOnly = !remaining.length && (interruptible || shellCount || mode || effort || updateFailed || goalTime || workflowRows.length);
  const panelBelow = emptyPrompt && !statusOnly && (cursor.y > botDiv || dropdownLines.length > 6);
  if (!/^[❯>]/.test(promptText) || hasPanelMarker || panelBelow) return overlay();
  const inputLines = [...promptLines, ...remaining];

  const cy = typeof cursor.y === 'number' ? cursor.y : 0;
  const cx = typeof cursor.x === 'number' ? cursor.x : 0;
  let mapped;
  if (cy < topDiv) {
    mapped = { area: 1, x: cx, y: cy, visible: Boolean(cursor.visible) };
  } else if (cy > topDiv && cy < botDiv) {
    mapped = { area: 2, x: cx, y: cy - (topDiv + 1), visible: Boolean(cursor.visible) };
  } else if (cy > botDiv) {
    mapped = { area: 2, x: cx, y: Math.min(inputLines.length - 1, promptLines.length + cursorRow), visible: Boolean(cursor.visible) };
  } else {
    mapped = { area: 2, x: cx, y: 0, visible: Boolean(cursor.visible) };
  }

  return {
    overlay: false,
    mode,
    effort,
    ultracode,
    promptTitle,
    updateFailed,
    goalTime,
    interruptible,
    workflowRows,
    shellCount,
    tasksFocused,
    chatLines,
    inputLines,
    cursor: mapped,
  };
}

/**
 * Persistent tmux -C Control Mode bridge hosting a real native `claude` CLI pane.
 * Typical capture-pane latency is ~0.12ms over the persistent pipe.
 */
export class TmuxNativeBridge extends EventEmitter {
  constructor({ binPath, sessionId, cwd, claudeArgs = [], customCommand = null, width = 70, height = 28 }) {
    super();
    this.tmux = resolveTmuxBin();
    if (!this.tmux) throw new Error('tmux 3.2 or newer is required');
    this.binPath = binPath;
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.claudeArgs = claudeArgs;
    this.customCommand = customCommand;
    this.width = Math.max(24, width);
    this.height = Math.max(10, height);
    // A private server inherits the launching shell's provider and session environment.
    this.socket = 'bcc-' + sanitizeSessionId(sessionId);
    this.tmuxSession = `frame-${sanitizeSessionId(sessionId)}`;
    this.paneId = null;
    this.ctrlProc = null;
    this.rl = null;
    this.queue = [];
    this.inBlock = false;
    this.currentBlockFlags = '0';
    this.blockLines = [];
    this.closed = false;
    this.outputTimer = null;
    this.captureInFlight = false;
  }

  start() {
    const nodeBin = process.execPath;
    const cmd = this.customCommand || [
      shQuote(nodeBin),
      shQuote(this.binPath),
      'run',
      '--session', shQuote(this.sessionId),
      '--cwd', shQuote(this.cwd),
      '--backend', 'tmux',
      '--silent-statusline',
      ...(this.claudeArgs.length > 0 ? ['--', ...this.claudeArgs.map(shQuote)] : []),
    ].join(' ');

    this.paneId = execFileSync(
      this.tmux,
      [
        '-u', '-L', this.socket, '-f', '/dev/null',
        'set-option', '-s', 'focus-events', 'on', ';',
        'new-session', '-d',
        '-x', String(this.width),
        '-y', String(this.height),
        '-s', this.tmuxSession,
        '-c', this.cwd,
        '-P', '-F', '#{pane_id}',
        cmd,
      ],
      { encoding: 'utf8' }
    ).trim();

    spawnSync(this.tmux, ['-L', this.socket, 'set-option', '-t', this.tmuxSession, 'status', 'off'], { stdio: 'ignore' });
    spawnSync(this.tmux, ['-L', this.socket, 'set-option', '-t', this.tmuxSession, 'remain-on-exit', 'off'], { stdio: 'ignore' });
    spawnSync(this.tmux, ['-L', this.socket, 'set-option', '-t', this.tmuxSession, 'escape-time', '10'], { stdio: 'ignore' });
    spawnSync(this.tmux, ['-L', this.socket, 'set-option', '-g', 'default-terminal', 'screen-256color'], { stdio: 'ignore' });
    spawnSync(this.tmux, ['-L', this.socket, 'set-option', '-ga', 'terminal-overrides', ',*:Tc'], { stdio: 'ignore' });

    this.ctrlProc = spawn(
      this.tmux,
      ['-u', '-L', this.socket, '-C', 'attach-session', '-t', this.tmuxSession],
      { stdio: ['pipe', 'pipe', 'ignore'] }
    );
    this.rl = readline.createInterface({ input: this.ctrlProc.stdout });
    this.rl.on('line', line => this._handleLine(line));

    // A disconnect can deliver EPIPE or a process error before the exit event.
    const disconnected = () => {
      if (!this.closed) {
        this.close();
        this.emit('exit');
      }
    };
    this.ctrlProc.on('exit', disconnected);
    this.ctrlProc.on('error', disconnected);
    this.ctrlProc.stdin.on('error', disconnected);

    // Arm this only after attachment. The pane starts detached and would otherwise
    // be destroyed before the control client could connect.
    this._sendSilent('set-option destroy-unattached on');

    // Set explicit client viewport size so tmux doesn't shrink the pane to 80x24 default
    this._sendSilent(`refresh-client -C ${this.width}x${this.height}`);
  }

  _rejectPending(err) {
    while (this.queue.length > 0) {
      this.queue.shift().reject(err);
    }
  }

  _handleLine(line) {
    if (!this.inBlock && line.startsWith('%begin ')) {
      const parts = line.split(' ');
      this.inBlock = true;
      this.blockId = line.slice(7);
      // flags === '1' means response to a command we sent; '0' is unsolicited tmux startup block
      this.currentBlockFlags = parts[3] || '0';
      this.blockLines = [];
      return;
    }
    if (this.inBlock && (line === '%end ' + this.blockId || line === '%error ' + this.blockId)) {
      const isErr = line.startsWith('%error ');
      const isClientReply = this.currentBlockFlags === '1';
      const collected = this.blockLines;
      this.inBlock = false;
      this.currentBlockFlags = '0';
      this.blockLines = [];
      if (isClientReply) {
        const pending = this.queue.shift();
        if (pending) {
          if (isErr) pending.reject(new Error(collected.join('\n') || 'tmux command error'));
          else pending.resolve(collected);
        }
      }
      return;
    }
    if (this.inBlock) {
      this.blockLines.push(line);
      return;
    }
    if (line.startsWith('%output ') || line.startsWith('%extended-output ')) {
      if (!this.outputTimer) {
        this.outputTimer = setTimeout(() => {
          this.outputTimer = null;
          this.emit('dirty');
        }, 16);
      }
      return;
    }
    if (line.startsWith('%exit') || line.startsWith('%window-close')) {
      if (!this.closed) {
        this.close();
        this.emit('exit');
      }
    }
  }

  _sendSilent(cmdLine) {
    if (!this.ctrlProc || !this.ctrlProc.stdin.writable || this.closed) return;
    // Note: tmux -C ALWAYS emits a %begin/%end pair for every command we write
    this.queue.push({ resolve: () => {}, reject: () => {} });
    this.ctrlProc.stdin.write(cmdLine + '\n');
  }

  exec(cmdLine) {
    if (!this.ctrlProc || !this.ctrlProc.stdin.writable || this.closed) {
      return Promise.reject(new Error('tmux control bridge closed'));
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.ctrlProc.stdin.write(cmdLine + '\n');
    });
  }

  // Snapshot once per scroll gesture so live output cannot shift the lines being read.
  async captureChatHistory() {
    const [lines, meta] = await Promise.all([
      this.exec(`capture-pane -t ${this.paneId} -e -p -S -`),
      this.exec(`display-message -p -t ${this.paneId} '#{pane_height}'`),
    ]);
    const height = Number(meta[0]);
    if (!height || lines.length < height) return [];
    const screen = splitNativeClaudeScreen(lines.slice(-height));
    if (screen.overlay) return [];
    return lines.slice(0, -height).concat(screen.chatLines);
  }

  async captureFrame() {
    if (this.closed || !this.paneId || this.captureInFlight) return null;
    this.captureInFlight = true;
    try {
      const [lines, metaLines] = await Promise.all([
        this.exec(`capture-pane -t ${this.paneId} -e -p`),
        this.exec(`display-message -p -t ${this.paneId} '#{cursor_x} #{cursor_y} #{cursor_flag} #{pane_dead} #{alternate_on} #{mouse_any_flag} #{mouse_standard_flag} #{mouse_button_flag}'`),
      ]);
      const parts = (metaLines[0] || '').trim().split(/\s+/);
      const cursor = {
        x: Number(parts[0]) || 0,
        y: Number(parts[1]) || 0,
        visible: parts[2] !== '0',
      };
      const dead = parts[3] === '1';
      return { lines, cursor, dead, alternate: parts[4] === '1', mouse: parts.slice(5).includes('1') };
    } catch {
      return null;
    } finally {
      this.captureInFlight = false;
    }
  }

  sendRawBytes(buf) {
    if (!buf || buf.length === 0 || !this.paneId || this.closed) return;
    // Strip any stray terminal focus-event sequences (\x1b[I, \x1b[O)
    const cleaned = [];
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0x1b && buf[i + 1] === 0x5b && (buf[i + 2] === 0x49 || buf[i + 2] === 0x4f)) {
        i += 2;
        continue;
      }
      cleaned.push(buf[i]);
    }
    if (cleaned.length === 0) return;

    const hex = cleaned.map(b => b.toString(16).padStart(2, '0'));
    // Chunk very large pastes safely
    const maxBytes = 128;
    for (let i = 0; i < hex.length; i += maxBytes) {
      this._sendSilent(`send-keys -t ${this.paneId} -H ${hex.slice(i, i + maxBytes).join(' ')}`);
    }
    if (!this.outputTimer) {
      this.outputTimer = setTimeout(() => {
        this.outputTimer = null;
        this.emit('dirty');
      }, 20);
    }
  }

  sendText(text) {
    this.sendRawBytes(Buffer.from(String(text), 'utf8'));
  }

  resize(width, height) {
    const w = Math.max(24, Math.floor(width));
    const h = Math.max(10, Math.floor(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this._sendSilent(`refresh-client -C ${w}x${h}`);
    this._sendSilent(`resize-window -t ${this.tmuxSession} -x ${w} -y ${h}`);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.outputTimer) {
      clearTimeout(this.outputTimer);
      this.outputTimer = null;
    }
    this._rejectPending(new Error('bridge closed'));
    try { this.rl?.close(); } catch {}
    try {
      spawnSync(this.tmux, ['-L', this.socket, 'kill-session', '-t', '=' + this.tmuxSession], {
        stdio: 'ignore',
        timeout: 1500,
      });
    } catch {}
    try { this.ctrlProc?.kill('SIGTERM'); } catch {}
  }
}
