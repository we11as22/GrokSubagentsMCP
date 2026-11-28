import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Agent, JsonlLocalAgentStore, createFileSystemTools, tempFs } from '@cursor/sdk';
import { Team, findOutcome, findProgress } from '../lib/team.mjs';
import { roleConfig } from '../lib/roles.mjs';

function fixture(t, {hold = false, ...options} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'grok-team-test-')));
  const first = join(root, 'project');
  const second = join(root, 'worktree');
  const state = join(root, 'state');
  for (const dir of [first, second, state]) mkdirSync(dir);
  const runtime = { calls: [], sessions: new Map(),
    async send(channel, brief, data) {
      this.calls.push({ channel, brief, data });
      const id = `session-${data.continuationToken}`;
      const session = { id, waitForCompletion: async () => hold ? new Promise(() => {}) : ({ status: 'finished', result: 'done' }) };
      this.sessions.set(id, session);
      return session;
    },
    async getSession(_channel, id) { return this.sessions.get(id) ?? null; },
  };
  const team = new Team({ state, roots: [root], enabled: true, ...options });
  t.after(() => { team.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, first, second, state, team, runtime };
}

const start = (scope, workspace, request = 'task-1') => ({ action: 'submit', scope, workspace, request, brief: 'Edit the specified fixture.' });
const status = (scope, request = 'task-1') => ({ action: 'status', scope, request });

test('separate chats can edit separate existing checkouts and reuse their own SDK session', async t => {
  const { first, second, team, runtime, state, root } = fixture(t);
  const [a, b] = await Promise.all([
    team.run('dev', start('chat-a', first), runtime),
    team.run('dev', start('chat-b', second), runtime),
  ]);
  assert.notEqual(a.sessionId, b.sessionId);
  assert.deepEqual(new Set(runtime.calls.map(c => c.data.workspaceDir)), new Set([first, second]));
  await team.run('dev', { action: 'status', scope: 'chat-a', request: 'task-1', wait: 1 }, runtime);
  const reopened = new Team({ state, roots: [root], enabled: true });
  t.after(() => reopened.close());
  const resumed = await reopened.run('dev', start('chat-a', first, 'task-2'), runtime);
  assert.equal(resumed.sessionId, a.sessionId);
  assert.equal(runtime.calls.length, 3);
});

test('deduplicates simultaneous submits and serializes Grok writers in the same checkout', async t => {
  const { first, team, runtime } = fixture(t, {hold:true});
  const request = start('chat-a', first);
  await Promise.all([team.run('dev', request, runtime), team.run('dev', request, runtime)]);
  assert.equal(runtime.calls.length, 1);
  assert.equal((await team.run('dev', start('chat-b', first), runtime)).status, 'busy');
  assert.equal((await team.run('review', start('chat-b', first), runtime)).status, 'running');
});

test('checks explicit scope, path boundaries and the live execution gate', async t => {
  const { first, root, team, runtime } = fixture(t);
  const outside = join(root, 'outside');
  symlinkSync(dirname(root), outside);
  await assert.rejects(team.run('dev', start('chat-a', outside), runtime), /allowed workspace/);
  const missingOutside = join(dirname(root), 'outside-allowed-roots', 'missing');
  await assert.rejects(team.run('dev', start('chat-a', missingOutside), runtime), /allowed workspace/);
  team.enabled = false;
  await assert.rejects(team.run('advisor', start('chat-a', first), runtime), /disabled/);
  assert.equal(runtime.calls.length, 0);
});

test('messages are scoped and do not start a turn; nested agents cannot submit', async t => {
  const { first, team, runtime } = fixture(t);
  const a = await team.run('dev', start('chat-a', first), runtime);
  const worker = { ...runtime, session: { id: a.sessionId, channelId: 'codex-team' } };
  await team.run('dev', { action: 'message', to: 'review', brief: 'Ready on checkout' }, worker);
  await assert.rejects(team.run('dev', start('chat-other', first), worker), /coordinator/);
  assert.equal((await team.run('review', { action: 'inbox', scope: 'chat-other' }, runtime)).messages.length, 0);
  assert.equal((await team.run('review', { action: 'inbox', scope: 'chat-a' }, runtime)).messages[0].text, 'Ready on checkout');
  assert.equal(runtime.calls.length, 1);
});

test('roles retain their explicit sandbox and tool permissions', () => {
  for (const role of ['dev', 'review', 'advisor']) {
    const config = roleConfig(role);
    assert.equal(config.local.sandbox, true);
    assert.equal(config.runtime, 'local');
    assert.equal(config.tools.includes('shell'), false);
    assert.equal(config.tools.includes('task'), false);
    assert.equal(config.tools.includes('delete'), false);
    assert.equal(config.tools.includes('edit'), role === 'dev');
  }
});

test('a completed turn releases both the checkout and global slot without a status poll', async t => {
  const { first, team, runtime } = fixture(t, { maxActive: 1 });
  await team.run('dev', start('chat-a', first), runtime);
  await new Promise(resolve => setImmediate(resolve));
  const second = await team.run('dev', start('chat-b', first), runtime);
  assert.ok(second.sessionId);
  assert.equal(runtime.calls.length, 2);
});

test('restart recovers durable results and releases interrupted submissions without resending', async t => {
  const { first, second, team, runtime } = fixture(t);
  const anId = 'interrupted-sdk-session';
  team.db.prepare(`INSERT INTO tasks(scope,role,request,workspace,digest,status,sessionId)
    VALUES('finished','dev','first',?,'fixture','running',?),('lost','dev','first',?,'fixture','starting',NULL)`)
    .run(first, anId, second);
  await team.restore(async (_role, { sessionId }) => {
    if (sessionId === anId) return { sessionId, running: false, outcome: { status: 'finished', result: 'saved answer' } };
  });
  assert.equal((await team.run('dev', {action:'status', scope:'finished', request:'first'}, runtime)).result, 'saved answer');
  assert.equal((await team.run('dev', {action:'status', scope:'lost', request:'first'}, runtime)).status, 'interrupted');
  assert.equal(runtime.calls.length, 0);
  assert.ok((await team.run('dev', start('new-scope', second), runtime)).sessionId);
});

test('ambiguous submission reconciles by delivery, keeps the lock while live, and is never resent', async t => {
  const { first, second, team, runtime } = fixture(t, { maxActive: 1 });
  const submit = start('chat-a', first);
  let rejected = 0;
  runtime.send = async () => { rejected++; throw new Error('SDK reply lost'); };
  assert.equal((await team.run('dev', submit, runtime)).status, 'unknown');
  assert.equal((await team.run('dev', submit, runtime)).status, 'unknown');
  runtime.inspect = async (_role, task) => {
    assert.match(task.continuationToken, /^[a-f0-9]{64}$/);
    assert.equal(task.request, submit.request);
    return { sessionId: 'late-id', running: true, outcome: { status: 'finished', result: 'done' } };
  };
  assert.equal((await team.run('dev', status('chat-a'), runtime)).sessionId, 'late-id');
  assert.equal((await team.run('dev', start('chat-b', first), runtime)).reason, 'checkout_write');
  assert.equal((await team.run('review', start('chat-c', second), runtime)).reason, 'parallel_limit');
  await team.reconcilePending(async () => ({ sessionId: 'late-id', running: false, outcome: { status: 'finished', result: 'done' } }));
  assert.equal((await team.run('dev', status('chat-a'), runtime)).result, 'done');
  assert.equal(rejected, 1);
});

test('status timeouts release their waiters without adding SDK completion watchers', async t => {
  const { first, team, runtime } = fixture(t);
  let finish;
  let watches = 0;
  const outcome = new Promise(resolve => { finish = resolve; });
  const session = { id: 'observed', waitForCompletion: () => {
    watches++;
    return outcome;
  } };
  runtime.send = async () => session;
  runtime.sessions.set(session.id, session);
  await team.run('dev', start('chat-a', first), runtime);
  for (let i = 0; i < 4; i++) {
    assert.equal((await team.run('dev', { ...status('chat-a'), wait: 0.001 }, runtime)).status, 'running');
  }
  assert.equal(watches, 1);
  assert.equal(team.statusWaiters.size, 0);
  const completed = team.run('dev', { ...status('chat-a'), wait: 2 }, runtime);
  finish({ status: 'finished', result: 'from original handle' });
  assert.equal((await completed).result, 'from original handle');
  assert.equal(watches, 1);
  assert.equal(team.statusWaiters.size, 0);
});

test('a confirmed idle SDK session releases an unrecorded request, and an unavailable SDK does not', async t => {
  const { first, team, runtime } = fixture(t);
  runtime.send = async () => { throw new Error('SDK reply lost'); };
  await team.run('dev', start('chat-a', first), runtime);
  await team.restore(async () => { throw new Error('SDK temporarily unavailable'); });
  assert.equal((await team.run('dev', status('chat-a'), runtime)).status, 'unknown');
  await team.reconcilePending(async () => ({ sessionId: 'idle', running: false }));
  assert.equal((await team.run('dev', status('chat-a'), runtime)).status, 'interrupted');
});

test('a confirmed missing delivery with no known session does not consume the scope budget', async t => {
  const { first, team, runtime } = fixture(t, { maxTurns: 1 });
  const send = runtime.send;
  runtime.send = async () => { throw new Error('SDK reply lost'); };
  runtime.inspect = async () => undefined;
  await team.run('dev', start('chat-a', first), runtime);
  assert.equal((await team.run('dev', status('chat-a'), runtime)).status, 'interrupted');
  runtime.send = send;
  assert.ok((await team.run('dev', start('chat-a', first, 'explicit-retry'), runtime)).sessionId);
});

test('cancel reconciles an ambiguous live session and stops the resolved session id', async t => {
  const { first, team, runtime } = fixture(t);
  runtime.send = async () => { throw new Error('SDK reply lost'); };
  let stopped = false;
  runtime.inspect = async () => stopped
    ? { sessionId: 'late-id', running: false, outcome: { status: 'cancelled' } }
    : { sessionId: 'late-id', running: true };
  runtime.stop = async id => { assert.equal(id, 'late-id'); stopped = true; };
  await team.run('dev', start('chat-a', first), runtime);
  assert.equal((await team.run('dev', { ...status('chat-a'), action: 'cancel' }, runtime)).status, 'cancelled');
});

test('restart keeps a live session reserved until the SDK reports it idle', async t => {
  const { first, team, runtime } = fixture(t, { hold: true });
  const task = await team.run('dev', start('chat-a', first), runtime);
  await team.restore(async () => ({ sessionId: task.sessionId, running: true }));
  assert.equal((await team.run('dev', start('chat-b', first), runtime)).reason, 'checkout_write');
  await team.reconcilePending(async () => ({ sessionId: task.sessionId, running: false, outcome: { status: 'finished', result: 'restored' } }));
  assert.equal((await team.run('dev', status('chat-a'), runtime)).result, 'restored');
  assert.equal(runtime.calls.length, 1);
});

test('lost sessions do not consume model budget and can be replaced explicitly', async t => {
  const { first, team, runtime } = fixture(t, { maxTurns: 3 });
  const firstRun = await team.run('advisor', start('chat-a', first), runtime);
  const firstToken = runtime.calls[0].data.continuationToken;
  await team.run('advisor', status('chat-a'), runtime);
  const premature = await team.run('advisor', { ...start('chat-a', first, 'premature'), fresh: true }, runtime);
  assert.equal(premature.status, 'error');
  runtime.sessions.delete(firstRun.sessionId);
  for (const request of ['lost-a', 'lost-b']) {
    assert.equal((await team.run('advisor', start('chat-a', first, request), runtime)).status, 'session_lost');
  }
  assert.equal(runtime.calls.length, 1);
  const send = runtime.send;
  runtime.send = async (...args) => {
    const session = await send.apply(runtime, args);
    runtime.sessions.delete(session.id);
    session.id = 'replacement';
    runtime.sessions.set(session.id, session);
    return session;
  };
  const reset = { ...start('chat-a', first, 'replace'), fresh: true };
  const replacement = await team.run('advisor', reset, runtime);
  assert.equal(replacement.sessionId, 'replacement');
  assert.equal(runtime.calls[1].data.continuationToken, firstToken);
  assert.equal((await team.run('advisor', reset, runtime)).sessionId, replacement.sessionId);
  await assert.rejects(team.run('advisor', { ...reset, fresh: false }, runtime), /different inputs/);
  const next = await team.run('advisor', start('chat-a', first, 'follow-up'), runtime);
  assert.equal(next.sessionId, replacement.sessionId);
});

test('pages full results without splitting a surrogate pair and recovers older truncated results', async t => {
  const { first, team, runtime } = fixture(t);
  const full = 'a'.repeat(4499) + '🧪' + 'rest';
  const session = { id: 'result-id', waitForCompletion: async () => ({ status: 'finished', result: full }) };
  runtime.send = async () => session;
  runtime.sessions.set(session.id, session);
  await team.run('advisor', start('chat-a', first), runtime);
  const preview = await team.run('advisor', status('chat-a'), runtime);
  const read = offset => team.run('advisor', { ...status('chat-a'), action: 'result', offset }, runtime);
  assert.equal(preview.result.length, 4499);
  assert.equal(preview.nextOffset, 4499);
  const tail = await read(preview.nextOffset);
  assert.equal(preview.result + tail.result, full);
  assert.equal(tail.nextOffset, undefined);
  await assert.rejects(read(4500), /result offset/);
  team.db.prepare("UPDATE tasks SET outcome=? WHERE scope='chat-a'").run(JSON.stringify({result: full.slice(0, 4500)}));
  assert.equal((await team.run('advisor', status('chat-a'), runtime)).resultIncomplete, true);
  assert.equal((await read(0)).resultIncomplete, true);
  runtime.inspect = async () => ({ sessionId: 'result-id', running: false, outcome: { status: 'finished', result: full } });
  assert.equal((await read(4499)).result, tail.result);
  assert.equal((await team.run('advisor', status('chat-a'), runtime)).resultIncomplete, undefined);
});

test('recovery accepts delivery nudge events and ignores malformed terminal records', () => {
  const events = [
    { type: 'nudge.delivered', turnId: 'turn-1', data: { deliveryId: 'task-1' } },
    { type: 'turn.failed', turnId: 'turn-1' },
    { type: 'turn.completed', turnId: 'turn-1', data: { result: 'done' } },
  ];
  assert.equal(findOutcome(events, 'task-1').result, 'done');
  assert.equal(findOutcome(events, 'other'), undefined);
  assert.equal(findOutcome([events[0], { ...events[2], data: {} }], 'task-1').result, '');
});

test('progress reports only matching model calls and does not double count reasoning', () => {
  const events = [
    { type: 'message.received', turnId: 'turn-1', data: { deliveryIds: ['wanted'] } },
    { type: 'turn.started', turnId: 'turn-1', at: '2026-11-28T00:00:00Z', data: {} },
    { type: 'model_call.completed', turnId: 'turn-1', data: { modelCallId: 'm1', usage: { outputTokens: 2, reasoningTokens: 1 } } },
    { type: 'model_call.completed', turnId: 'turn-1', data: { modelCallId: 'm2', usage: { outputTokens: 4, reasoningTokens: 2 } } },
    { type: 'model_call.completed', turnId: 'turn-2', data: { modelCallId: 'm3', usage: { outputTokens: 99 } } },
  ];
  const progress = findProgress(events, 'wanted', Date.parse('2026-11-28T00:00:10Z'));
  assert.equal(progress.modelCalls, 2);
  assert.equal(progress.elapsedSeconds, 10);
  assert.equal(progress.usage.outputTokens, 6);
  assert.equal(progress.usage.reasoningTokens, 3);
  assert.equal(findProgress(events, 'missing'), undefined);
});

test('overdue turns cancel once without starting a replacement', async t => {
  const { first, team, runtime } = fixture(t, { hold: true });
  const running = await team.run('dev', { ...start('chat-a', first), timeoutSeconds: 3 }, runtime);
  let stops = 0;
  const lifecycle = {
    stop: async (id, profile) => { assert.equal(id, running.sessionId); assert.equal(profile, 'dev'); stops++; },
    inspect: async () => ({ sessionId: running.sessionId, running: false, outcome: { status: 'cancelled' } }),
  };
  assert.equal(await team.expireDue(lifecycle, Date.now()), 0);
  assert.equal(await team.expireDue(lifecycle, Date.now() + 4000), 1);
  assert.equal(await team.expireDue(lifecycle, Date.now() + 4000), 0);
  assert.equal(stops, 1);
  assert.equal(runtime.calls.length, 1);
  assert.equal((await team.run('dev', status('chat-a'), runtime)).status, 'cancelled');
});

test('Git process variables cannot bind unrelated repositories to one team', async t => {
  const { first, second, team, runtime } = fixture(t, { hold: true });
  for (const workspace of [first, second]) execFileSync('git', ['-C', workspace, 'init', '-q']);
  const prior = process.env.GIT_DIR;
  t.after(() => {
    if (prior === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prior;
  });
  process.env.GIT_DIR = join(first, '.git');
  await team.run('dev', start('scope-a', first), runtime);
  await assert.rejects(team.run('dev', { ...start('scope-a', second), member: 'dev2' }, runtime), /another repository/);
});

test('a turn completed while reading progress still reports its terminal result', async t => {
  const { first, team, runtime } = fixture(t);
  let finish;
  const outcome = new Promise(resolve => { finish = resolve; });
  const session = { id: 'progress-session', waitForCompletion: () => outcome };
  runtime.sessions.set(session.id, session);
  runtime.send = async () => session;
  runtime.progress = async () => {
    finish({ status: 'finished', result: 'done while reading progress' });
    await new Promise(resolve => setImmediate(resolve));
  };
  await team.run('dev', start('scope-a', first), runtime);
  assert.equal((await team.run('dev', status('scope-a'), runtime)).result, 'done while reading progress');
});

test('subdirectories in a single checkout share a write lock', async t => {
  const { first, team, runtime } = fixture(t);
  const a = join(first, 'a');
  const b = join(first, 'b');
  for (const dir of [a, b]) mkdirSync(dir);
  execFileSync('git', ['-C', first, 'init', '-q']);
  runtime.send = async () => ({ id: 'active', waitForCompletion: () => new Promise(() => {}) });
  await team.run('dev', start('chat-a', a), runtime);
  const second = await team.run('dev', start('chat-b', b), runtime);
  assert.equal(second.reason, 'checkout_write');
});

test('an in-flight stop keeps the slot reserved even when a status call sees completion', async t => {
  const { first, team, runtime } = fixture(t, { maxActive: 1 });
  let completeTurn, finishStop;
  const completion = new Promise(resolve => { completeTurn = resolve; });
  const pendingStop = new Promise(resolve => { finishStop = resolve; });
  runtime.send = async () => {
    let observed = false;
    const session = { id: 'active', waitForCompletion: () => {
      if (observed) return new Promise(() => {});
      observed = true;
      return completion;
    } };
    runtime.sessions.set(session.id, session);
    return session;
  };
  runtime.stop = () => pendingStop;
  await team.run('dev', start('chat-a', first), runtime);
  const cancel = team.run('dev', { action: 'cancel', scope: 'chat-a', request: 'task-1' }, runtime);
  completeTurn({ status: 'cancelled' });
  await team.run('dev', { action: 'status', scope: 'chat-a', request: 'task-1', wait: 1 }, runtime);
  try {
    assert.equal((await team.run('dev', start('chat-b', first), runtime)).status, 'busy');
  } finally {
    finishStop();
    assert.equal((await cancel).status, 'cancelled');
  }
  assert.equal((await team.run('dev', status('chat-a'), runtime)).status, 'cancelled');
});


test('all role tool lists are accepted by the actual Cursor SDK without inference', async t => {
  const root = mkdtempSync(join(tmpdir(), 'grok-profile-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  for (const role of ['dev', 'review', 'advisor']) {
    const agent = await Agent.create({
      apiKey: 'fixture-not-a-real-key', tools: roleConfig(role).tools,
      local: { cwd: root, store: new JsonlLocalAgentStore(root) },
    });
    await agent[Symbol.asyncDispose]();
  }
  const fs = tempFs();
  const create = await createFileSystemTools(fs).Write.execute({path:'fixture.txt', contents:'created'});
  assert.equal(create.type, 'edit');
  assert.equal(create.result.status, 'success');
  assert.equal(await fs.read('/fixture.txt'), 'created');
});
