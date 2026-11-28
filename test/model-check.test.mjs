import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkModelCatalog, readCursorApiKey } from '../lib/model-check.mjs';

const high = { id: 'reasoning_effort', value: 'high' };
const medium = { id: 'reasoning_effort', value: 'medium' };
const fast = { id: 'fast', value: 'true' };
const standard = { id: 'fast', value: 'false' };

test('matches catalog IDs and aliases and reports an unsupported setting or unavailable role model', () => {
  const catalog = [{
    id: 'grok-4.7',
    aliases: ['grok-current'],
    parameters: [
      { id: 'reasoning_effort', values: [{ value: 'high' }, { value: 'medium' }] },
      { id: 'fast', values: [{ value: 'false' }] },
    ],
  }];
  const results = checkModelCatalog(catalog, {
    dev: { id: 'grok-current', params: [medium, standard] },
    review: { id: 'grok-4.7', params: [high, fast] },
    advisor: { id: 'grok-unavailable' },
  });
  assert.deepEqual(results[0], { role: 'dev', modelId: 'grok-current', problems: [] });
  assert.match(results[1].problems[0], /fast.*true.*false/i);
  assert.match(results[2].problems[0], /not available/i);
});

test('checks presets with their parameter combinations and allows the account default when no parameters are set', () => {
  const catalog = [{
    id: 'grok-fixture',
    variants: [{ params: [high, standard] }, { params: [medium, fast] }],
  }];
  const results = checkModelCatalog(catalog, {
    dev: { id: 'grok-fixture', params: [high, standard] },
    review: { id: 'grok-fixture', params: [high, fast] },
    advisor: { id: 'grok-fixture' },
  });
  assert.deepEqual(results[0].problems, []);
  assert.match(results[1].problems[0], /parameter combination/i);
  assert.deepEqual(results[2].problems, []);
});

test('accepts a matching preset when some parameter definitions are missing', () => {
  const catalog = [{
    id: 'grok-fixture',
    parameters: [{ id: 'reasoning_effort', values: [{ value: 'high' }] }],
    variants: [{ params: [high, standard] }],
  }];
  const [selected] = checkModelCatalog(catalog, {
    review: { id: 'grok-fixture', params: [high, standard] },
  });
  assert.deepEqual(selected.problems, []);
});

test('reads a local Cursor key only from absolute, owner-private JSON files', t => {
  const root = mkdtempSync(join(tmpdir(), 'grok-catalog-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, 'config.local.json');
  const credential = join(root, 'credentials.json');
  const key = 'crsr_fixture';
  writeFileSync(config, JSON.stringify({ cursorCredentialsFile: credential }), { mode: 0o600 });
  writeFileSync(credential, JSON.stringify({ apiKey: key }), { mode: 0o600 });
  assert.equal(readCursorApiKey(config), key);

  chmodSync(credential, 0o644);
  assert.throws(() => readCursorApiKey(config), /credential.*private/i);
  chmodSync(credential, 0o600);
  writeFileSync(credential, `{"apiKey":"${key}"`);
  assert.throws(() => readCursorApiKey(config), error => {
    assert.match(error.message, /credential.*JSON/i);
    assert.ok(!error.message.includes(key));
    return true;
  });
  writeFileSync(config, JSON.stringify({ cursorCredentialsFile: 'credentials.json' }));
  assert.throws(() => readCursorApiKey(config), /credential.*absolute/i);
});
