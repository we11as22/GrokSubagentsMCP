import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@grok/agent-sdk';
import { Team } from './lib/team.mjs';
import { roles } from './lib/roles.mjs';
import { inspectSdkSession, readSdkCost, readSdkProgress } from './lib/sdk-state.mjs';
import { configureTools } from './lib/tool.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(root, 'config.local.json');

function privateText(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('A private absolute file path is required.');
  if ((statSync(path).mode & 0o077) !== 0) throw new Error('Set mode 0600 on the local configuration and key files.');
  return readFileSync(path, 'utf8').trim();
}

function teamLimits(limits = {}) {
  if (limits === null || typeof limits !== 'object' || Array.isArray(limits)) throw new Error('Configure limits as an object.');
  for (const [key, value] of Object.entries(limits)) {
    if (!['maxActive', 'maxTurns', 'timeoutSeconds'].includes(key) || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`Invalid team limit: ${key}.`);
    }
  }
  return limits;
}

async function main() {
  const config = JSON.parse(privateText(configPath));
  if (config.enabled !== true) throw new Error('Grok is disabled in config.local.json.');
  if (!Array.isArray(config.roots) || !config.roots.length || config.roots.some(path => typeof path !== 'string' || !isAbsolute(path))) {
    throw new Error('Configure absolute workspace roots.');
  }
  const credentials = JSON.parse(privateText(config.cursorCredentialsFile));
  const apiKey = credentials.apiKey;
  if (typeof apiKey !== 'string' || !apiKey.startsWith('crsr_')) throw new Error('Use a personal Cursor SDK credential.');
  const authToken = privateText(config.mcpTokenFile);
  if (!/^[a-f0-9]{64}$/.test(authToken)) throw new Error('Use a 64-character hex token for the local MCP.');
  const port = config.port ?? 18747;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local port.');
  const state = resolve(root, '.state');
  mkdirSync(state, { mode: 0o700, recursive: true });
  const team = new Team({ state, roots: config.roots, blockedRoots: [root], enabled: true, ...teamLimits(config.limits) });
  async function sdkRequest(role, path, method = 'GET') {
    if (!roles.includes(role)) throw new Error('Invalid role.');
    const url = `http://127.0.0.1:${port}/grok-${role}/v1/${path}`;
    const response = await fetch(url, {
      method, headers: { authorization: `Bearer ${authToken}` },
      // Keep a checkout reserved until the stop is acknowledged. A client
      // timing out must not let a delayed stop interrupt the next turn.
      signal: method === 'GET' ? AbortSignal.timeout(5000) : undefined,
      redirect: 'error',
    });
    if (!response.ok && response.status !== 404) throw new Error(`SDK ${method} returned HTTP ${response.status}.`);
    return response;
  }
  const inspect = (role, task) => inspectSdkSession(sdkRequest, role, task);
  const progress = (role, id, request) => readSdkProgress(sdkRequest, role, id, request);
  const cost = (role, id) => readSdkCost(sdkRequest, role, id);
  async function stop(role, id) {
    const response = await sdkRequest(role, `session/${encodeURIComponent(id)}/stop`, 'POST');
    if (!response.ok) throw new Error(`SDK stop returned HTTP ${response.status}.`);
  }
  const handle = await serve(resolve(root, 'agents'), {
    host: '127.0.0.1', port, stateRoot: resolve(state, 'sdk'), apiKey, authToken,
    schedules: false, reminders: false, playground: false, docs: false,
  });
  try {
    const pending = await team.restore(inspect);
    if (pending) console.log(`Checked ${pending} unfinished team record(s). No work resent.`);
  } catch (error) {
    await handle.close();
    team.close();
    throw error;
  }
  configureTools({ team, inspect, progress, cost, stop });
  let reconciling = false;
  const recoveryTimer = setInterval(async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      await team.reconcilePending(inspect);
    } catch {
      console.error('Unable to reconcile pending team tasks.');
    } finally {
      reconciling = false;
    }
  }, 15_000);
  recoveryTimer.unref();
  const expire = { inspect, stop: (id, role) => stop(role, id) };
  const deadlineTimer = setInterval(() => {
    void team.expireDue(expire).catch(() => { console.error('Unable to check Grok task deadlines.'); });
  }, 1000);
  deadlineTimer.unref();
  console.log(`Grok Agent SDK ready on ${handle.url}.`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
    clearInterval(recoveryTimer);
    clearInterval(deadlineTimer);
    await handle.close();
    team.close();
  });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
