import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadAgentProject } from '@grok/agent-sdk';
import { findReviewFindings, reviewFindingsSchema } from '../lib/review-findings.mjs';

const finding = {
  severity: 'high',
  file: 'src/batch.ts',
  line: 4,
  title: 'Maximum batch size rejected',
  impact: 'A batch exactly at the accepted limit is rejected.',
};
const findings = { verdict: 'findings', summary: 'The maximum size regressed.', findings: [finding] };
const clean = { verdict: 'no-findings', summary: 'No substantive findings.', findings: [] };

function tagged(turnId, report, kind = 'review-findings') {
  return { type: 'artifact.tagged', turnId, data: { id: 'artifact-1', kind, source: 'model', data: report } };
}

test('review report keeps finding counts consistent with the verdict', () => {
  assert.equal(reviewFindingsSchema.safeParse(findings).success, true);
  assert.equal(reviewFindingsSchema.safeParse(clean).success, true);
  assert.equal(reviewFindingsSchema.safeParse({ ...findings, findings: [] }).success, false);
  assert.equal(reviewFindingsSchema.safeParse({ ...clean, findings: [finding] }).success, false);
  assert.equal(reviewFindingsSchema.safeParse({ ...findings, findings: [{ ...finding, line: 0 }] }).success, false);
  assert.equal(reviewFindingsSchema.safeParse({ ...findings, findings: [{ ...finding, impact: ' ' }] }).success, false);
});

test('selects the latest valid review report for exactly the requested turn', () => {
  const events = [
    tagged('a', findings),
    tagged('b', findings),
    tagged('a', clean),
    tagged('a', { ...clean, findings: [finding] }),
    tagged('a', findings, 'unrelated-kind'),
    { type: 'turn.completed', turnId: 'a', data: findings },
    tagged(undefined, findings),
  ];
  assert.deepEqual(findReviewFindings(events, 'a'), clean);
  assert.deepEqual(findReviewFindings(events, 'b'), findings);
  assert.equal(findReviewFindings(events, 'c'), undefined);
  assert.equal(findReviewFindings(events, undefined), undefined);
});

test('the installed SDK exposes the validated tag_artifact tool in Review', async () => {
  const project = await loadAgentProject(fileURLToPath(new URL('../agents/grok-review', import.meta.url)));
  const artifactTool = project.agent.tools.find(tool => tool.name === 'tag_artifact');
  assert.equal(artifactTool?.execution, 'server');
  assert.equal(artifactTool.definition.inputSchema.safeParse({ kind: 'review-findings', data: findings }).success, true);
  assert.equal(artifactTool.definition.inputSchema.safeParse({ kind: 'review-findings', data: { ...clean, findings: [finding] } }).success, false);
});
