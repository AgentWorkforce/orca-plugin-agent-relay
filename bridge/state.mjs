import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, realpath, rename, stat, unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { relayBase } from './relay.mjs';

const digest = (text) => createHash('sha256').update(text).digest('hex');

async function readJson(path) {
  let file;
  try {
    file = await open(path, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = await file.stat();
    if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077))) {
      throw new Error('Bridge configuration and state must be private files (chmod 600)');
    }
    return JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

function selections(value = []) {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new Error('Bridge selections must be arrays of nonempty strings');
  }
  return new Set(value);
}

export async function configFrom(path = join(homedir(), '.config', 'orca-agent-relay', 'config.json')) {
  if (!isAbsolute(path)) throw new Error('Bridge configuration path must be absolute');
  const raw = await readJson(path);
  if (raw === null) return null;
  const { workspaceKey, orcaCommand = 'orca', bridgeCodex = false } = raw;
  const base = relayBase(raw.baseUrl);
  if (typeof workspaceKey !== 'string' || !workspaceKey.trim() ||
      (orcaCommand !== 'orca' && (typeof orcaCommand !== 'string' || !isAbsolute(orcaCommand))) ||
      typeof bridgeCodex !== 'boolean') {
    throw new Error('Invalid Agent Relay bridge configuration');
  }
  return {
    base, workspaceKey, orcaCommand, bridgeCodex,
    statePath: resolve(dirname(path), `state-${digest(`${base}\n${workspaceKey}`).slice(0, 24)}.json`),
    worktreeIds: selections(raw.worktreeIds),
    sessionIds: selections(raw.sessionIds),
  };
}

export async function openState(path) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && ((await stat(directory)).mode & 0o077)) {
    throw new Error('Bridge configuration directory must be private (chmod 700)');
  }
  // The OS releases this lock if Orca terminates the worker during shutdown.
  const stateKey = join(await realpath(directory), basename(path));
  const lease = createServer((connection) => connection.destroy());
  const port = 32768 + parseInt(digest(stateKey).slice(0, 4), 16) % 32767;
  lease.listen({ host: '127.0.0.1', port, exclusive: true });
  try {
    await once(lease, 'listening');
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      throw new Error('Another bridge owns this state or its lock port is busy');
    }
    throw error;
  }
  lease.unref();
  const close = () => new Promise((resolveClose, reject) => {
    lease.close((error) => error ? reject(error) : resolveClose());
  });
  try {
    let data = await readJson(path);
    if (data !== null && (data.version !== 1 || typeof data.installation !== 'string' ||
        !data.sessions || typeof data.sessions !== 'object' || Array.isArray(data.sessions))) {
      throw new Error('Unrecognized Agent Relay bridge state');
    }
    const state = {
      get data() { return data; },
      close,
      async update(change) {
        const next = structuredClone(data ?? { version: 1, installation: randomUUID(), sessions: {} });
        change(next);
        const temporary = `${path}.${randomUUID()}.tmp`;
        const file = await open(temporary, 'wx', 0o600);
        try {
          try {
            await file.writeFile(JSON.stringify(next), 'utf8');
            await file.sync();
          } finally {
            await file.close();
          }
          await rename(temporary, path);
        } catch (error) {
          await unlink(temporary).catch(() => {});
          throw error;
        }
        data = next;
      },
    };
    if (!data) await state.update(() => {});
    return state;
  } catch (error) {
    await close();
    throw error;
  }
}

export function agentName(installation, sessionId) {
  return `orca-${digest(`${installation}\n${sessionId}`).slice(0, 28)}`;
}
