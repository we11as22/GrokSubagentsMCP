import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod/v4';

export const roles = ['dev', 'review', 'advisor'];
export const devMembers = ['dev', 'dev2', 'dev3'];
export function profileFor(member) {
  return devMembers.includes(member) ? 'dev' : member;
}

const readTools = ['read', 'grep', 'glob', 'ls'];
const descriptions = {
  dev: 'Implement an independent slice. Up to three Dev members can work in separate worktrees of the same task and exchange messages through team.',
  review: 'Give independent findings for a material or risky candidate. A concrete diff and acceptance criteria make the review useful.',
  advisor: 'Give a practical second opinion for substantive brainstorming, consequential decisions, or a stalled plan that needs a simpler way forward.',
};

const model = z.strictObject({
  id: z.string().trim().min(1),
  reasoningEffort: z.string().trim().min(1).nullable(),
  fast: z.boolean().nullable(),
  context: z.string().trim().min(1).nullable().optional(),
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
  const { id, reasoningEffort, fast, context } = models[role];
  const params = [];
  if (reasoningEffort !== null) params.push({ id: 'reasoning_effort', value: reasoningEffort });
  if (fast !== null) params.push({ id: 'fast', value: String(fast) });
  if (context != null) params.push({ id: 'context', value: context });
  return {
    name: `grok-${role}`,
    description: descriptions[role],
    model: { id, params },
    runtime: 'local',
    local: { sandbox: true },
    tools: role === 'dev' ? [...readTools, 'edit'] : [...readTools],
    concurrency: { maxRunningTurns: role === 'dev' ? devMembers.length : 2 },
  };
}
