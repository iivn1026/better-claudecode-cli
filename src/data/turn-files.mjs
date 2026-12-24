import { spawn } from 'node:child_process';
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, parse, resolve } from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../core/paths.mjs';

const outputs = new Set((
  '.html .htm .pdf .md .txt .rtf .doc .docx .ppt .pptx .xls .xlsx .csv .tsv .json .ipynb ' +
  '.png .jpg .jpeg .svg .gif .webp .heic .avif .bmp .tiff .wav .mp3 .m4a .mp4 .mov .webm .zip'
).split(' '));
const ignored = new Set(['node_modules', '__pycache__', 'vendor', 'target']);

export function isArtifact(path) {
  return outputs.has(extname(path).toLowerCase()) && !/[/\\](?:package(?:-lock)?|tsconfig)\.json$/i.test(path);
}

export async function openArtifact(path, launch = spawn, platform = process.platform) {
  if (!path || !isArtifact(path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  const options = { stdio: 'ignore', windowsHide: true };
  let command = platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
  let args = [resolve(path)];
  if (platform === 'win32') {
    command = 'powershell.exe';
    options.env = { ...process.env, BCC_OPEN_PATH: resolve(path) };
    args = ['-NoProfile', '-NonInteractive', '-Command', 'Invoke-Item -LiteralPath $env:BCC_OPEN_PATH -ErrorAction Stop'];
  }
  return new Promise(resolveOpen => {
    const child = launch(command, args, options);
    child.once('error', () => resolveOpen(false));
    child.once('exit', code => resolveOpen(code === 0));
  });
}

// Shell tools report no file list. Compare metadata only around the command,
// bounded to avoid traversing a home directory or blocking large workspaces.
function snapshot(cwd) {
  const files = Object.create(null);
  const dirs = [cwd];
  const recurse = cwd !== homedir() && cwd !== parse(cwd).root;
  let remaining = 12000;
  while (dirs.length) {
    const dir = dirs.shift();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || ignored.has(entry.name)) continue;
      if (--remaining < 0) return { files, partial: true };
      const path = join(dir, entry.name);
      if (entry.isDirectory() && recurse) dirs.push(path);
      if (!entry.isFile()) continue;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) files[path] = [stat.mtimeMs, stat.size, stat.ino].join(':');
    }
  }
  return { files, partial: false };
}

export function toolFiles(event, activityFile) {
  const cwd = resolve(event.cwd || process.cwd());
  const input = event.tool_input || {};
  if (['Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(event.tool_name)) {
    const file = input.file_path || input.notebook_path;
    if (!file || event.hook_event_name !== 'PostToolUse') return [];
    return [{ path: resolve(cwd, file), action: event.tool_response?.type === 'create' ? 'add' : 'edit' }];
  }
  if (!['Bash', 'PowerShell'].includes(event.tool_name) || !/^[\w-]+$/.test(event.tool_use_id || '')) return [];
  const path = join(dirname(activityFile), 'before-' + event.tool_use_id + '.json');
  if (event.hook_event_name === 'PreToolUse') {
    writeJsonAtomic(path, snapshot(cwd));
    return [];
  }
  const before = readJsonSafe(path);
  rmSync(path, { force: true });
  if (!before?.files) return [];
  const after = snapshot(cwd);
  const changes = [];
  for (const [file, stamp] of Object.entries(after.files)) {
    const old = before.files[file];
    if (old === stamp || (!old && before.partial)) continue;
    changes.push({ path: file, action: old ? 'edit' : 'add' });
  }
  if (!after.partial) {
    for (const file of Object.keys(before.files)) {
      if (!(file in after.files)) changes.push({ path: file, action: 'delete' });
    }
  }
  return changes;
}
