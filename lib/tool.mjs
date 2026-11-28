import { defineTool } from '@grok/agent-sdk/tools';
import { z } from 'zod/v4';

let runtime;
export function configureTools(options) { runtime = options; }

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const scope = id.describe('Stable random ID for one Codex task. Grok uses the scope of its SDK session for mail.');
const request = id.describe('Unique submission ID within a scope and role. Reuse it when retrying the same submit.');
const brief = z.string().min(1).max(6000).describe('Instructions and expected result for one assigned task.');
const inputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('submit'), scope, request,
    workspace: z.string().describe('Absolute path to an existing allowed checkout or worktree.'),
    brief,
    fresh: z.boolean().optional().describe('Allow a new SDK session when the previous one is lost.'),
  }),
  z.strictObject({
    action: z.literal('status'), scope, request,
    wait: z.number().min(0).max(20).optional().describe('Wait for up to this many seconds.'),
  }),
  z.strictObject({
    action: z.literal('result'), scope, request,
    offset: z.number().int().min(0).optional().describe('Start at zero or use nextOffset from the previous page.'),
  }),
  z.strictObject({ action: z.literal('cancel'), scope, request }),
  z.strictObject({
    action: z.literal('message'), scope: scope.optional(),
    to: z.enum(['dev', 'review', 'advisor', 'codex']),
    brief: z.string().min(1).max(1500).describe('Short note to store without starting a turn.'),
  }),
  z.strictObject({
    action: z.literal('inbox'), scope: scope.optional(),
    to: z.literal('codex').optional().describe('Set to codex when reading the coordinator inbox.'),
    after: z.number().int().min(0).optional().describe('Return only messages after this message ID.'),
  }),
]);

export function teamTool(role) {
  return defineTool({
    description: `Grok ${role} tasks and scoped messages. Codex can submit, check status, read result pages, or cancel. Codex and Grok can use message and inbox. Mail never starts a model turn.`,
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
