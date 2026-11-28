import { defineArtifacts } from '@grok/agent-sdk/artifacts';
import { reviewFindingsKind, reviewFindingsSchema } from '../../../lib/review-findings.mjs';

export default defineArtifacts({
  kinds: {
    [reviewFindingsKind]: {
      description: 'The final verdict and up to eight evidence-backed findings for this review turn. Leave the artifact key unset.',
      schema: reviewFindingsSchema,
    },
  },
  agentTool: true,
});
