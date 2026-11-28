import { z } from 'zod/v4';

export const reviewFindingsKind = 'review-findings';

const finding = z.strictObject({
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  file: z.string().trim().min(1).max(350),
  line: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(160),
  impact: z.string().trim().min(1).max(500),
});

const summary = z.string().trim().min(1).max(600);

export const reviewFindingsSchema = z.discriminatedUnion('verdict', [
  z.strictObject({
    verdict: z.literal('findings'),
    summary,
    findings: z.array(finding).min(1).max(8),
  }),
  z.strictObject({
    verdict: z.literal('no-findings'),
    summary,
    findings: z.array(finding).length(0),
  }),
]);

export function findReviewFindings(events, turnId) {
  if (typeof turnId !== 'string' || turnId.length === 0) return undefined;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event?.type !== 'artifact.tagged' || event.turnId !== turnId || event.data?.kind !== reviewFindingsKind) continue;
    const parsed = reviewFindingsSchema.safeParse(event.data.data);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}
