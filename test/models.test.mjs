import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadModels, roleConfig, roles } from '../lib/roles.mjs';

test('loads the shipped defaults and applies local model overrides by role', t => {
  const root = mkdtempSync(join(tmpdir(), 'grok-models-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const defaults = new URL('../models.json', import.meta.url);
  const local = join(root, 'models.local.json');
  const baseline = { id: 'grok-4.7', reasoningEffort: 'high', fast: false, context: '500k' };
  assert.deepEqual(loadModels(defaults), { dev: baseline, review: baseline, advisor: baseline });
  for (const role of roles) {
    assert.deepEqual(roleConfig(role).model.params.find(({ id }) => id === 'context'), {
      id: 'context', value: '500k',
    });
  }

  writeFileSync(local, JSON.stringify({
    default: { reasoningEffort: 'medium' },
    roles: { review: { id: 'fixture-review-model', fast: true, context: null } },
  }));
  const defaultOverride = { ...baseline, reasoningEffort: 'medium' };
  assert.deepEqual(loadModels(defaults, local), {
    dev: defaultOverride,
    review: { ...defaultOverride, id: 'fixture-review-model', fast: true, context: null },
    advisor: defaultOverride,
  });

  writeFileSync(local, JSON.stringify({ roles: { typo: { id: 'fixture' } } }));
  assert.throws(() => loadModels(defaults, local), /models\.local\.json.*typo/s);
});
