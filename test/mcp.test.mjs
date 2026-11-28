import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadAgentProject } from '@grok/agent-sdk';
import { Team } from '../lib/team.mjs';
import { inspectSdkSession } from '../lib/sdk-state.mjs';
import { configureTools } from '../lib/tool.mjs';

// The official SDK runner seam keeps this integration test offline.
const { startServer } = await import(new URL('../node_modules/@grok/agent-sdk/dist/internal/server.js', import.meta.url));
const projectRoot = fileURLToPath(new URL('../agents', import.meta.url));

test('official MCP passes the two checkout bindings and resumes the same conversation', async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'grok-mcp-test-')));
  const a = join(temp, 'checkout-a');
  const b = join(temp, 'checkout-b');
  mkdirSync(a);
  const git = args => execFileSync('git', ['-C', a, ...args], { stdio: 'pipe' });
  git(['init', '-q']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture', '--allow-empty']);
  git(['worktree', 'add', '-q', '--detach', b]);
  const outside = join(temp, 'private.txt');
  writeFileSync(outside, 'outside fixture');
  for (const dir of [a, b]) symlinkSync(outside, join(dir, 'escape.txt'));
  const team = new Team({ roots: [temp], state: temp, enabled: true });
  const calls = [];
  const sdkRequest = (role, path) => fetch(`${handle.url}/grok-${role}/v1/${path}`, { headers });
  const inspect = (role, task) => inspectSdkSession(sdkRequest, role, task);
  configureTools({ team, inspect });
  const longResult = 'a'.repeat(5000) + 'end';
  const mounts = await Promise.all(['dev', 'review', 'advisor'].map(async role => ({
    slug: `grok-${role}`,
    project: await loadAgentProject(join(projectRoot, `grok-${role}`)),
  })));
  const authToken = 'fixture-local-auth';
  const open = () => startServer(mounts, {
    host: '127.0.0.1', port: 0, stateRoot: join(temp, 'sdk'), apiKey: 'fixture-not-a-cursor-key',
    authToken, schedules: false, reminders: false, docs: false, playground: false,
    runner: { async runTurn(request) {
      calls.push(request);
      assert.ok(request.fs);
      await assert.rejects(request.fs.read('/workspace/escape.txt'));
      await assert.rejects(request.fs.write('/workspace/escape.txt', 'changed'));
      if (request.tools.includes('edit')) await request.fs.write('/workspace/result.txt', 'fixture edit');
      return { status: 'finished', result: `fixture:${request.sessionId}\n${longResult}` };
    } },
  });
  let handle = await open();
  t.after(async () => { await handle.close(); team.close(); rmSync(temp, { recursive: true, force: true }); });
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${authToken}` };
  async function rpc(role, method, params) {
    const response = await fetch(`${handle.url}/grok-${role}/v1/mcp`, {
      method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.ok(!json.error, JSON.stringify(json.error));
    return json.result;
  }
  async function call(role, input) {
    const result = await rpc(role, 'tools/call', { name: 'call_tool', arguments: { toolName: 'team', input } });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text).result;
  }
  function submit(scope, workspace, request = 'first') {
    return call('dev', { action: 'submit', scope, workspace, request, brief: 'Fixture read and edit.' });
  }
  const available = await rpc('dev', 'tools/list', {});
  assert.ok(available.tools.some(tool => tool.name === 'call_tool' && tool.description.includes('team')));
  assert.equal(Object.hasOwn(available.tools.find(tool => tool.name === 'ask').inputSchema.properties, 'workspaceDir'), false);
  const [left, right] = await Promise.all([submit('thread-a', a), submit('thread-b', b)]);
  assert.notEqual(left.sessionId, right.sessionId);
  assert.equal((await submit('thread-a', a)).sessionId, left.sessionId);
  const result = await call('dev', { action: 'status', scope: 'thread-a', request: 'first', wait: 5 });
  assert.equal(result.status, 'reported');
  assert.equal(result.nextOffset, 4500);
  const tail = await call('dev', { action: 'result', scope: 'thread-a', request: 'first', offset: result.nextOffset });
  assert.equal(result.result + tail.result, `fixture:${left.sessionId}\n${longResult}`);
  assert.equal(tail.nextOffset, undefined);
  const resumed = await submit('thread-a', a, 'followup');
  assert.equal(resumed.sessionId, left.sessionId);
  await call('dev', { action: 'status', scope: 'thread-a', request: 'followup', wait: 5 });
  await handle.close();
  // Simulate the local process stopping after SDK completion but before it
  // copied the session id and terminal result into the team database.
  team.db.prepare("UPDATE tasks SET status='starting',sessionId=NULL,outcome=NULL WHERE scope='thread-b'").run();
  handle = await open();
  await team.restore(inspect);
  const recovered = await call('dev', { action: 'status', scope: 'thread-b', request: 'first', wait: 5 });
  assert.equal(recovered.status, 'reported');
  assert.equal(recovered.sessionId, right.sessionId);
  assert.equal(recovered.nextOffset, 4500);
  const recoveredTail = await call('dev', { action: 'result', scope: 'thread-b', request: 'first', offset: recovered.nextOffset });
  assert.equal(recovered.result + recoveredTail.result, `fixture:${right.sessionId}\n${longResult}`);
  assert.equal(calls.length, 3);
  assert.deepEqual(new Set(calls.map(request => request.workspaceDir)), new Set([a, b]));
  assert.ok(calls.every(request => request.fs && !request.tools.includes('shell') && !request.tools.includes('task') && Object.keys(request.customTools).some(name => name.includes('team'))));
  assert.equal(readFileSync(outside, 'utf8'), 'outside fixture');
  for (const dir of [a, b]) assert.equal(readFileSync(join(dir, 'result.txt'), 'utf8'), 'fixture edit');
});
