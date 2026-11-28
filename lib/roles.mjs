import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod/v4';

export const roles = ['dev', 'review', 'advisor'];
const readTools = ['read', 'grep', 'glob', 'ls'];

const model = z.strictObject({
  id: z.string().trim().min(1),
  reasoningEffort: z.string().trim().min(1).nullable(),
  fast: z.boolean().nullable(),
});
const modelOverride = model.partial();
const roleOverrides = z.strictObject(Object.fromEntries(roles.map(role => [role, modelOverride.optional()])));
const defaultsSchema = z.strictObject({ default: model, roles: roleOverrides.optional() });
const localSchema = z.strictObject({ default: modelOverride.optional(), roles: roleOverrides.optional() });

function readModels(path, schema) {
  let config;
  try {
    config = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read model configuration ${path}: ${error.message}`, { cause: error });
  }
  const parsed = schema.safeParse(config);
  if (!parsed.success) {
    throw new Error(`Invalid model configuration ${path}: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export function loadModels(defaultsPath, localPath) {
  const defaults = readModels(defaultsPath, defaultsSchema);
  const local = localPath && existsSync(localPath) ? readModels(localPath, localSchema) : {};
  return Object.fromEntries(roles.map(role => [role, {
    ...defaults.default,
    ...local.default,
    ...defaults.roles?.[role],
    ...local.roles?.[role],
  }]));
}

const models = loadModels(new URL('../models.json', import.meta.url), new URL('../models.local.json', import.meta.url));

export function roleConfig(role) {
  if (!roles.includes(role)) throw new Error('Unknown role.');
  const { id, reasoningEffort, fast } = models[role];
  const params = [];
  if (reasoningEffort !== null) params.push({ id: 'reasoning_effort', value: reasoningEffort });
  if (fast !== null) params.push({ id: 'fast', value: String(fast) });
  return {
    name: `grok-${role}`,
    model: { id, params },
    runtime: 'local',
    local: { sandbox: true },
    tools: role === 'dev' ? [...readTools, 'edit'] : [...readTools],
    concurrency: { maxRunningTurns: 2 },
  };
}
