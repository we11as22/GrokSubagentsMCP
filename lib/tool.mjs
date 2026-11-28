import { defineTool } from '@grok/agent-sdk/tools';
import { z } from 'zod/v4';

let runtime;
export function configureTools(options) { runtime = options; }

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const scope = id.optional();
const brief = z.string().min(1).max(6000);
const inputSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('submit'), scope: id, request: id, workspace: z.string(), brief, fresh: z.boolean().optional() }),
  z.strictObject({ action: z.literal('status'), scope: id, request: id, wait: z.number().min(0).max(20).optional() }),
  z.strictObject({ action: z.literal('result'), scope: id, request: id, offset: z.number().int().min(0).optional() }),
  z.strictObject({ action: z.literal('cancel'), scope: id, request: id }),
  z.strictObject({ action: z.literal('message'), scope, to: z.enum(['dev', 'review', 'advisor', 'codex']), brief: brief.max(1500) }),
  z.strictObject({ action: z.literal('inbox'), scope, to: z.literal('codex').optional(), after: z.number().int().min(0).optional() }),
]);

export function teamTool(role) {
  return defineTool({
    description: 'Codex submits, checks, or cancels bounded work and reads result pages. Team members send and read short task-scoped messages. A message never starts a turn.',
    inputSchema,
    effect: input => ['status', 'result', 'inbox'].includes(input.action) ? 'read' : 'write',
    execute(input, ctx) {
      if (!runtime) throw new Error('Grok team runtime is unavailable.');
      return runtime.team.run(role, input, {
        session: ctx.session,
        send: ctx.send,
        getSession: ctx.getSession,
        stop: id => runtime.stop(role, id),
        inspect: runtime.inspect,
      });
    },
  });
}
