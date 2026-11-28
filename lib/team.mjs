import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { devMembers, profileFor, roles } from './roles.mjs';
import { findReviewFindings } from './review-findings.mjs';

export const channel = 'codex-team';
const active = "('starting','running','cancelling','unknown')";
const promptLength = 6000;
const resultPageSize = 4500;
const usageFields = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'];

function requireId(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(value)) {
    throw new Error(`Supply a stable ${name} of 1–96 letters, digits, underscores or hyphens.`);
  }
  return value;
}

function text(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new Error(`Supply nonempty text of at most ${limit} characters.`);
  }
  return value;
}

function continuationKey({ scope, role, workspace }) {
  return createHash('sha256').update(JSON.stringify([scope, role, workspace])).digest('hex');
}

function checkoutRoot(workspace) {
  for (let path = workspace; path !== dirname(path); path = dirname(path)) {
    if (existsSync(join(path, '.git'))) return path;
  }
  return workspace;
}

function overlaps(a, b) {
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep) || checkoutRoot(a) === checkoutRoot(b);
}

function isWithin(root, path) {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function repositoryKey(workspace) {
  const root = checkoutRoot(workspace);
  if (!existsSync(join(root, '.git'))) return `directory:${workspace}`;
  // Linked worktrees have separate checkout roots and one shared Git directory.
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']) delete env[name];
  const common = execFileSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000, env,
  }).trim();
  return `git:${realpathSync(resolve(root, common))}`;
}

function findDelivery(events, request) {
  return events.find(({ type, data }) =>
    (type === 'message.received' && Array.isArray(data?.deliveryIds) && data.deliveryIds.includes(request)) ||
    (type === 'nudge.delivered' && data?.deliveryId === request));
}

export function findProgress(events, request, now = Date.now()) {
  const delivery = findDelivery(events, request);
  if (!delivery?.turnId) return undefined;
  const turn = events.filter(event => event.turnId === delivery.turnId);
  const start = turn.find(event => event.type === 'turn.started');
  const terminal = turn.find(event => ['turn.completed', 'turn.failed'].includes(event.type));
  const startAt = Date.parse(start?.at ?? delivery.at);
  const finishAt = Date.parse(terminal?.at);
  const usage = {};
  const counted = new Set();
  let modelCalls = 0;
  for (const event of turn) {
    if (event.type !== 'model_call.completed') continue;
    const id = event.data?.modelCallId;
    if (id && counted.has(id)) continue;
    if (id) counted.add(id);
    modelCalls++;
    for (const field of usageFields) {
      const value = event.data?.usage?.[field];
      if (Number.isFinite(value) && value >= 0) usage[field] = (usage[field] ?? 0) + value;
    }
  }
  return {
    phase: terminal ? terminal.type.slice(5) : start ? 'running' : 'queued',
    modelCalls,
    ...(Number.isFinite(startAt) ? { elapsedSeconds: Math.max(0, Math.floor(((Number.isFinite(finishAt) ? finishAt : now) - startAt) / 1000)) } : {}),
    ...(Object.keys(usage).length ? { usage } : {}),
  };
}

export function findOutcome(events, request) {
  const delivery = findDelivery(events, request);
  if (!delivery?.turnId) return undefined;
  const terminal = events.find(event => event.turnId === delivery.turnId && event.data &&
    ['turn.completed', 'turn.failed'].includes(event.type));
  if (!terminal) return undefined;
  if (terminal.type === 'turn.completed') {
    return {
      status: 'finished', result: terminal.data.result ?? '', usage: terminal.data.usage,
      review: findReviewFindings(events, delivery.turnId),
    };
  }
  return {
    status: terminal.data.status === 'cancelled' ? 'cancelled' : 'error',
    errorMessage: terminal.data.message, usage: findProgress(events, request)?.usage,
  };
}

function splitsSurrogatePair(result, offset) {
  const before = result.charCodeAt(offset - 1);
  const after = result.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function resultPage(result, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > result.length || splitsSurrogatePair(result, offset)) {
    throw new Error('Invalid result offset. Use the returned nextOffset.');
  }
  let end = Math.min(offset + resultPageSize, result.length);
  if (splitsSurrogatePair(result, end)) end--;
  return { result: result.slice(offset, end), ...(end < result.length ? { nextOffset: end } : {}) };
}

function taskKey({ scope, role, request }) {
  return `${scope}/${role}/${request}`;
}

export class Team {
  constructor({ state, roots, blockedRoots = [], enabled = false, maxTurns = 5, maxActive = 3, timeoutSeconds }) {
    this.enabled = enabled;
    this.roots = roots;
    this.blockedRoots = blockedRoots.map(root => realpathSync(root));
    this.maxTurns = maxTurns;
    this.maxActive = maxActive;
    this.timeoutSeconds = timeoutSeconds;
    this.stopOutcomes = new Map();
    this.expiring = new Set();
    this.statusWaiters = new Map();
    this.db = new DatabaseSync(join(state, 'team.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS tasks (
        scope TEXT NOT NULL, role TEXT NOT NULL, request TEXT NOT NULL,
        workspace TEXT NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL,
        sessionId TEXT, outcome TEXT, repository TEXT, deadline INTEGER,
        PRIMARY KEY (scope, role, request)
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY, scope TEXT NOT NULL, sender TEXT NOT NULL,
        recipient TEXT NOT NULL, text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_inbox ON messages(scope, recipient, id);
    `);
    const columns = this.db.prepare('PRAGMA table_info(tasks)').all().map(column => column.name);
    if (!columns.includes('repository')) this.db.exec('ALTER TABLE tasks ADD COLUMN repository TEXT');
    if (!columns.includes('deadline')) this.db.exec('ALTER TABLE tasks ADD COLUMN deadline INTEGER');
    this.db.exec('CREATE INDEX IF NOT EXISTS tasks_status_deadline ON tasks(status, deadline)');
  }

  close() {
    this.closed = true;
    this.db.close();
  }

  complete(row, outcome, sessionId = row.sessionId, expected = 'running') {
    if (this.closed) return;
    const status = outcome.status === 'finished' ? 'reported' : outcome.status;
    const payload = JSON.stringify({
      result: outcome.result, resultComplete: true, error: outcome.errorMessage?.slice(0, 500),
      usage: outcome.usage, budgetExempt: outcome.budgetExempt, review: outcome.review,
    });
    const { changes } = this.db.prepare('UPDATE tasks SET status=?,sessionId=?,outcome=? WHERE scope=? AND role=? AND request=? AND status=?')
      .run(status, sessionId, payload, row.scope, row.role, row.request, expected);
    if (changes) this.notifyStatus(row);
  }

  markUnknown(row, expected, sessionId = row.sessionId) {
    if (this.closed) return;
    const { changes } = this.db.prepare("UPDATE tasks SET status='unknown',sessionId=? WHERE scope=? AND role=? AND request=? AND status=?")
      .run(sessionId, row.scope, row.role, row.request, expected);
    if (changes) this.notifyStatus(row);
  }

  notifyStatus(row) {
    for (const resolve of this.statusWaiters.get(taskKey(row)) ?? []) resolve();
  }

  async waitForStatus(row, seconds) {
    const key = taskKey(row);
    const waiters = this.statusWaiters.get(key) ?? new Set();
    this.statusWaiters.set(key, waiters);
    let notify, timer;
    try {
      await new Promise(resolve => {
        notify = resolve;
        waiters.add(notify);
        timer = setTimeout(notify, Math.min(seconds, 20) * 1000);
      });
    } finally {
      clearTimeout(timer);
      waiters.delete(notify);
      if (!waiters.size) this.statusWaiters.delete(key);
    }
  }

  inspect(row, inspector, includeOutcomeWhileRunning = false) {
    return inspector(profileFor(row.role), {
      sessionId: row.sessionId, continuationToken: continuationKey(row), request: row.request, includeOutcomeWhileRunning,
    });
  }

  async reconcile(row, inspector) {
    if (!row || row.status !== 'unknown' || !inspector || this.closed) return;
    let state;
    try {
      state = await this.inspect(row, inspector);
    } catch {
      // An unavailable SDK is not evidence that an edit has stopped.
      return;
    }
    const sessionId = state?.sessionId ?? row.sessionId;
    if (state?.running) {
      this.markUnknown(row, 'unknown', sessionId);
      return;
    }
    const outcome = state?.outcome ?? {
      status: 'interrupted',
      errorMessage: 'The SDK has no running or completed delivery for this request. Nothing was resent.',
      budgetExempt: sessionId === null ? true : undefined,
    };
    this.complete(row, outcome, sessionId, 'unknown');
  }

  async reconcilePending(inspector) {
    if (this.closed) return 0;
    const rows = this.db.prepare("SELECT * FROM tasks WHERE status='unknown'").all();
    await Promise.all(rows.map(row => this.reconcile(row, inspector)));
    return rows.length;
  }

  async restore(inspector) {
    this.db.exec(`UPDATE tasks SET status='unknown' WHERE status IN ${active}`);
    return this.reconcilePending(inspector);
  }

  recordOutcome(row, outcome) {
    if (this.closed) return;
    if (!outcome || (outcome.status === 'finished' && outcome.result === undefined && !outcome.usage)) {
      this.markUnknown(row, 'running');
      return;
    }
    const current = this.row(row.scope, row.role, row.request);
    if (current?.sessionId !== row.sessionId) return;
    if (current.status === 'cancelling') {
      this.stopOutcomes.set(taskKey(row), outcome);
    } else if (current.status === 'running' || current.status === 'unknown') {
      this.complete(current, outcome, current.sessionId, current.status);
    }
  }

  watch(row, session) {
    void Promise.resolve().then(() => session.waitForCompletion()).then(outcome => this.recordOutcome(row, outcome)).catch(() => {
      this.markUnknown(row, 'running');
    }).catch(() => { console.error(`Unable to record completion for ${row.role}/${row.request}.`); });
  }

  workspace(input) {
    if (typeof input !== 'string' || !isAbsolute(input)) throw new Error('Supply an absolute workspace path.');
    const requested = resolve(input);
    const roots = [];
    for (const configured of this.roots) {
      try {
        roots.push({ configured, canonical: realpathSync(configured) });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (!roots.some(({ configured, canonical }) => isWithin(configured, requested) || isWithin(canonical, requested))) {
      throw new Error('Path is not an allowed workspace.');
    }
    const path = realpathSync(requested);
    if (this.blockedRoots.some(root => path === root || path.startsWith(root + sep) || root.startsWith(path + sep))) {
      throw new Error('The Grok service and its state are not an allowed workspace.');
    }
    if (!roots.some(({ canonical }) => isWithin(canonical, path)) || !statSync(path).isDirectory()) {
      throw new Error('Path is not an allowed workspace.');
    }
    return path;
  }

  row(scope, role, request) {
    return this.db.prepare('SELECT * FROM tasks WHERE scope=? AND role=? AND request=?').get(scope, role, request);
  }

  summary(row, offset = 0) {
    if (!row) throw new Error('Task not found in this scope.');
    const { result, resultComplete, budgetExempt: _budgetExempt, ...metadata } = JSON.parse(row.outcome ?? '{}');
    return {
      status: row.status, scope: row.scope, request: row.request,
      role: profileFor(row.role), ...(profileFor(row.role) === 'dev' ? { member: row.role } : {}),
      sessionId: row.sessionId, ...metadata,
      ...(row.deadline ? { deadline: new Date(row.deadline).toISOString() } : {}),
      ...(typeof result === 'string' ? resultPage(result, offset) : {}),
      ...(!resultComplete && result?.length === resultPageSize ? { resultIncomplete: true } : {}),
    };
  }

  async readResult(row, offset, inspector, includeReview = false) {
    const saved = this.summary(row);
    const wantsReview = includeReview && row.role === 'review' && !saved.review && (offset ?? 0) === 0;
    if (row.status === 'reported' && row.sessionId && inspector && (saved.resultIncomplete || wantsReview)) {
      let state;
      try {
        state = await this.inspect(row, inspector, true);
      } catch {
        return this.summary(row, offset);
      }
      if (state?.outcome?.status === 'finished' && typeof state.outcome.result === 'string' &&
        (saved.resultIncomplete || state.outcome.review)) {
        this.complete(row, { ...state.outcome, review: state.outcome.review ?? saved.review }, row.sessionId, 'reported');
        row = this.row(row.scope, row.role, row.request);
      }
    }
    return this.summary(row, offset);
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async run(profile, input, runtime) {
    if (!roles.includes(profile)) throw new Error('Unknown role.');
    const { action } = input;
    const direct = !runtime.session || runtime.session.channelId === 'direct';
    const binding = !direct && this.db.prepare(
      'SELECT scope,role FROM tasks WHERE sessionId=? LIMIT 1',
    ).get(runtime.session.id);
    const role = direct ? input.member ?? profile : binding?.role;
    const scope = direct ? requireId(input.scope, 'scope') : binding?.scope;
    if (!direct && !['message', 'inbox'].includes(action)) throw new Error('Only the coordinator can submit or manage work.');
    if (!scope || !role) throw new Error('This Grok session is not bound to a team.');
    if (profileFor(role) !== profile || (!direct && input.member !== undefined && input.member !== role)) {
      throw new Error('The selected team member is not available in this agent session.');
    }
    if (!direct && input.scope !== undefined && input.scope !== scope) {
      throw new Error('A Grok session can only use its own task scope.');
    }
    if (action === 'message') {
      const { to } = input;
      if (to !== 'codex' && !roles.includes(profileFor(to))) throw new Error('Unknown message recipient.');
      this.db.prepare('INSERT INTO messages(scope,sender,recipient,text) VALUES(?,?,?,?)')
        .run(scope, direct ? 'codex' : role, to, text(input.brief, 1500));
      return { status: 'stored' };
    }
    if (action === 'inbox') {
      const after = input.after ?? 0;
      if (!Number.isSafeInteger(after) || after < 0) throw new Error('Invalid message cursor.');
      const recipient = direct && input.to === 'codex' ? 'codex' : role;
      return { messages: this.db.prepare(
        'SELECT id,sender,text FROM messages WHERE scope=? AND recipient=? AND id>? ORDER BY id LIMIT 8',
      ).all(scope, recipient, after) };
    }
    const request = requireId(input.request, 'request');
    if (action === 'status') return this.status(scope, role, request, input.wait, runtime);
    if (action === 'result') return this.readResult(this.row(scope, role, request), input.offset, runtime.inspect, input.includeReview);
    if (action === 'cancel') return this.cancel(scope, role, request, runtime);
    if (action === 'cost') {
      const row = this.row(scope, role, request);
      if (!row?.sessionId || !runtime.cost) throw new Error('Session cost is unavailable for this request.');
      return runtime.cost(profile, row.sessionId);
    }
    if (action !== 'submit') throw new Error('Unknown action.');
    if (!this.enabled) throw new Error('Grok live execution is disabled.');
    const workspace = this.workspace(input.workspace);
    const brief = text(input.brief, promptLength);
    const timeoutSeconds = input.timeoutSeconds ?? this.timeoutSeconds;
    const deadline = timeoutSeconds == null ? null : Date.now() + timeoutSeconds * 1000;
    if (deadline !== null && (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds <= 0 ||
      !Number.isSafeInteger(deadline) || deadline > 8.64e15)) throw new Error('Invalid task timeout.');
    const timeoutKey = input.timeoutSeconds === undefined ? '' : `timeout-${input.timeoutSeconds}:`;
    const digest = (input.fresh ? 'fresh:' : '') + timeoutKey + createHash('sha256').update(brief).digest('hex');
    const admission = this.transaction(() => {
      const existing = this.row(scope, role, request);
      if (existing) {
        if (existing.workspace !== workspace || existing.digest !== digest) throw new Error('Request ID reused with different inputs.');
        return { reply: this.summary(existing) };
      }
      const repository = repositoryKey(workspace);
      const bound = this.db.prepare('SELECT workspace,repository FROM tasks WHERE scope=? ORDER BY repository IS NULL,rowid LIMIT 1').get(scope);
      if (bound && (bound.repository ?? repositoryKey(bound.workspace)) !== repository) {
        throw new Error('This scope already belongs to another repository or directory.');
      }
      const member = this.db.prepare('SELECT workspace FROM tasks WHERE scope=? AND role=? LIMIT 1').get(scope, role);
      if (member && member.workspace !== workspace) throw new Error('This member already uses a different workspace.');
      if (this.db.prepare(`SELECT 1 FROM tasks WHERE scope=? AND role=? AND status IN ${active}`).get(scope, role)) {
        return { reply: { status: 'busy', reason: 'role' } };
      }
      if (profile === 'dev') {
        const writers = this.db.prepare(`SELECT workspace FROM tasks WHERE role IN ('dev','dev2','dev3') AND status IN ${active}`).all();
        if (writers.some(writer => overlaps(writer.workspace, workspace))) {
          return { reply: { status: 'busy', reason: 'checkout_write' } };
        }
      }
      if (this.db.prepare(`SELECT COUNT(*) AS total FROM tasks WHERE status IN ${active}`).get().total >= this.maxActive) {
        return { reply: { status: 'busy', reason: 'parallel_limit' } };
      }
      const turns = this.db.prepare(`
        SELECT COUNT(*) AS total FROM tasks WHERE scope=?
        AND NOT (status IN ('error','session_lost') AND sessionId IS NULL)
        AND COALESCE(json_extract(outcome, '$.budgetExempt'), 0) = 0
      `).get(scope).total;
      if (turns >= this.maxTurns) {
        return { reply: { status: 'limit', reason: 'task_budget' } };
      }
      const previous = this.db.prepare('SELECT sessionId FROM tasks WHERE scope=? AND role=? AND sessionId IS NOT NULL ORDER BY rowid DESC LIMIT 1').get(scope, role);
      this.db.prepare("INSERT INTO tasks(scope,role,request,workspace,digest,status,repository,deadline) VALUES(?,?,?,?,?,'starting',?,?)")
        .run(scope, role, request, workspace, digest, repository, deadline);
      return { previous: previous?.sessionId };
    });
    if (admission.reply) return admission.reply;
    const row = this.row(scope, role, request);
    const continuationToken = continuationKey(row);
    let dispatched = false;
    let session;
    try {
      const previous = admission.previous && await runtime.getSession(channel, admission.previous);
      if (admission.previous && !previous && !input.fresh) {
        this.complete(row, {
          status: 'session_lost', errorMessage: 'Previous session is unavailable. Use a new request with fresh: true to start again in this scope.',
        }, null, 'starting');
        return this.summary(this.row(scope, role, request));
      }
      if (previous && input.fresh) {
        throw new Error('Previous session is available. Continue it without fresh: true.');
      }
      dispatched = true;
      session = await runtime.send(channel, brief, {
        continuationToken, workspaceDir: workspace, admission: 'coalesce', deliveryId: request,
      });
      if (previous && session.id !== admission.previous) {
        throw new Error('The SDK returned an unexpected session. Check the server state.');
      }
      this.db.prepare("UPDATE tasks SET status='running',sessionId=? WHERE scope=? AND role=? AND request=?")
        .run(session.id, scope, role, request);
      this.watch(this.row(scope, role, request), session);
    } catch (error) {
      if (dispatched) {
        this.markUnknown(row, 'starting', session?.id ?? null);
      } else {
        this.complete(row, { status: 'error', errorMessage: error.message }, null, 'starting');
      }
    }
    return this.summary(this.row(scope, role, request));
  }

  async cancel(scope, role, request, runtime) {
    let task = this.row(scope, role, request);
    if (task?.status === 'unknown') {
      await this.reconcile(task, runtime.inspect);
      task = this.row(scope, role, request);
    }
    if (!task?.sessionId || !['running', 'unknown'].includes(task.status)) return this.summary(task);
    const transition = this.db.prepare("UPDATE tasks SET status='cancelling' WHERE scope=? AND role=? AND request=? AND status=?")
      .run(scope, role, request, task.status);
    if (!transition.changes) return this.summary(this.row(scope, role, request));
    this.notifyStatus(task);
    let stopError;
    try {
      await runtime.stop(task.sessionId, profileFor(role));
    } catch {
      stopError = 'The SDK did not acknowledge the stop. Check status for the outcome.';
    }
    const key = taskKey(task);
    const outcome = this.stopOutcomes.get(key);
    this.stopOutcomes.delete(key);
    if (outcome) {
      this.complete(task, outcome, task.sessionId, 'cancelling');
    } else {
      this.markUnknown(task, 'cancelling');
      await this.reconcile(this.row(scope, role, request), runtime.inspect);
    }
    const result = this.summary(this.row(scope, role, request));
    return stopError && result.status === 'unknown' ? { ...result, error: stopError } : result;
  }

  async expireDue(runtime, now = Date.now()) {
    if (this.closed) return 0;
    const rows = this.db.prepare("SELECT scope,role,request FROM tasks WHERE deadline<=? AND status IN ('running','unknown')")
      .all(now).filter(row => !this.expiring.has(taskKey(row)));
    await Promise.all(rows.map(async row => {
      const key = taskKey(row);
      this.expiring.add(key);
      try {
        await this.cancel(row.scope, row.role, row.request, runtime);
      } finally {
        this.expiring.delete(key);
      }
    }));
    return rows.length;
  }

  async status(scope, role, request, wait = 0, runtime) {
    const row = this.row(scope, role, request);
    if (row?.status === 'running') await this.waitForStatus(row, wait);
    await this.reconcile(this.row(scope, role, request), runtime.inspect);
    const current = this.row(scope, role, request);
    if (current?.sessionId && runtime.progress && ['running', 'cancelling', 'unknown', 'cancelled', 'error'].includes(current.status)) {
      try {
        const progress = await runtime.progress(profileFor(role), current.sessionId, request);
        if (progress) return { ...this.summary(this.row(scope, role, request)), progress };
      } catch {
        // Progress is optional. The durable status remains usable during an SDK outage.
      }
    }
    return this.summary(this.row(scope, role, request));
  }
}
