import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdirSync, rmSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export function getHomeDir(env = process.env) {
  return env.BCC_HOME || homedir();
}

export function getConfigDir(env = process.env) {
  if (env.BCC_CONFIG_DIR) return env.BCC_CONFIG_DIR;
  if (process.platform === 'win32' && env.APPDATA && !env.BCC_HOME) {
    return join(env.APPDATA, 'better-claudecode-cli');
  }
  return join(getHomeDir(env), '.config', 'better-claudecode-cli');
}

export function getRuntimeBaseDir(env = process.env) {
  return join(getConfigDir(env), 'runtime');
}

export function sanitizeSessionId(id) {
  if (!id || typeof id !== 'string') return 'default';
  return id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'default';
}

export function getRuntimeDir(sessionId, env = process.env) {
  if (env.BCC_RUNTIME_DIR && !sessionId) return env.BCC_RUNTIME_DIR;
  const sid = sanitizeSessionId(sessionId || env.BCC_SESSION || 'default');
  return join(getRuntimeBaseDir(env), sid);
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  ensureDir(dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, filePath);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function shortenHome(targetPath, env = process.env) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  const home = homedir();
  if (home && targetPath === home) return '~';
  if (home && targetPath.startsWith(home + (process.platform === 'win32' ? '\\' : '/'))) {
    return '~' + targetPath.slice(home.length);
  }
  return targetPath;
}
