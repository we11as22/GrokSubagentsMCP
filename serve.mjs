import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@grok/agent-sdk';
import { Team, roles } from './lib/team.mjs';
import { inspectSdkSession } from './lib/sdk-state.mjs';
import { configureTools } from './lib/tool.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(root, 'config.local.json');

function privateText(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('A private absolute file path is required.');
  if ((statSync(path).mode & 0o077) !== 0) throw new Error('Set mode 0600 on the local configuration and key files.');
  return readFileSync(path, 'utf8').trim();
}

async function main() {
  const config = JSON.parse(privateText(configPath));
  if (config.enabled !== true) throw new Error('Grok is disabled. First qualify Happ routing for this exact SDK process.');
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
  const team = new Team({ state, roots: config.roots, blockedRoots: [root], enabled: true });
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
  configureTools({
    team, inspect,
    async stop(role, id) {
      const response = await sdkRequest(role, `session/${encodeURIComponent(id)}/stop`, 'POST');
      if (!response.ok) throw new Error(`SDK stop returned HTTP ${response.status}.`);
    },
  });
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
  console.log(`Grok Agent SDK ready on ${handle.url}.`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
    clearInterval(recoveryTimer);
    await handle.close();
    team.close();
  });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
