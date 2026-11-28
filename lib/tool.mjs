import { defineTool } from '@grok/agent-sdk/tools';
import { z } from 'zod/v4';
import { devMembers } from './roles.mjs';

let runtime;
export function configureTools(options) { runtime = options; }

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const scope = id.describe('Stable random ID for one Codex task. Grok uses the scope of its SDK session for mail.');
const request = id.describe('Unique submission ID within a scope and role. Reuse it when retrying the same submit.');
const brief = z.string().min(1).max(6000).describe('Instructions and expected result for one assigned task.');
const member = z.enum(devMembers).optional().describe('On grok_dev, select dev, dev2, or dev3. Default: dev. Reuse the same member for follow-ups.');
const inputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('submit'), scope, request, member,
    workspace: z.string().describe('Absolute path to an existing allowed checkout or worktree.'),
    brief,
    fresh: z.boolean().optional().describe('Allow a new SDK session when the previous one is lost.'),
    timeoutSeconds: z.number().int().positive().optional().describe('Ask the service to stop this request if its deadline is reached.'),
  }),
  z.strictObject({
    action: z.literal('status'), scope, request, member,
    wait: z.number().min(0).max(20).optional().describe('Wait for up to this many seconds.'),
  }),
  z.strictObject({
    action: z.literal('result'), scope, request, member,
    offset: z.number().int().min(0).optional().describe('Start at zero or use nextOffset from the previous page.'),
    includeReview: z.boolean().optional().describe('At offset zero, also read the structured findings from this Review turn when available.'),
  }),
  z.strictObject({ action: z.literal('cancel'), scope, request, member }),
  z.strictObject({ action: z.literal('cost'), scope, request, member }),
  z.strictObject({
    action: z.literal('message'), scope: scope.optional(),
    to: z.enum([...devMembers, 'review', 'advisor', 'codex']),
    brief: z.string().min(1).max(1500).describe('Short note to store without starting a turn.'),
  }),
  z.strictObject({
    action: z.literal('inbox'), scope: scope.optional(), member,
    to: z.literal('codex').optional().describe('Set to codex when reading the coordinator inbox.'),
    after: z.number().int().min(0).optional().describe('Return only messages after this message ID.'),
  }),
]);

export function teamTool(role) {
  const purpose = {
    dev: 'Use dev, dev2, and dev3 for genuinely independent slices in separate existing worktrees of the same repository. Reuse each member for its follow-ups.',
    review: 'Use for a material change or when independent findings could change acceptance. Provide the candidate and ask for structured findings only if you need them.',
    advisor: 'Use for substantive brainstorming, a consequential choice, or when the plan is stuck in unnecessary complexity.',
  }[role];
  return defineTool({
    description: `Grok ${role} tasks and scoped messages. ${purpose} Codex can submit, check live status, read result or session cost, and cancel. Codex and Grok can message peers and read inbox. Mail never starts a model turn.`,
    inputSchema,
    effect: input => ['status', 'result', 'cost', 'inbox'].includes(input.action) ? 'read' : 'write',
    execute(input, ctx) {
      if (!runtime) throw new Error('Grok team runtime is unavailable.');
      return runtime.team.run(role, input, {
        session: ctx.session,
        send: ctx.send,
        getSession: ctx.getSession,
        stop: id => runtime.stop(role, id),
        inspect: runtime.inspect,
        progress: runtime.progress,
        cost: runtime.cost,
      });
    },
  });
}
