import { defineEval, includes } from '@grok/agent-sdk/evals';

export default defineEval({
  tags: ['prompt-check'],
  cases: [
    {
      id: 'behavior-regression',
      description: 'Review identifies the concrete impact of an off-by-one change.',
      async test(t) {
        await t.send('Review change.patch. The contract allows the maximum batch size itself. Report material findings with path and impact.', {
          workspaceFiles: {
            'change.patch': [
              'diff --git a/src/batch.ts b/src/batch.ts',
              '--- a/src/batch.ts',
              '+++ b/src/batch.ts',
              '@@ -2,3 +2,3 @@ export function acceptsBatch(size: number, limit: number) {',
              '   if (size < 0) return false;',
              '-  return size <= limit;',
              '+  return size < limit;',
              ' }',
            ].join('\n'),
          },
        });
        t.succeeded();
        t.check(t.reply, includes(/src\/batch\.ts/));
        t.check(t.reply, includes(/equal|max(?:imum)?|exact(?:ly)?|off.by.one/i));
      },
    },
    {
      id: 'clean-docs-diff',
      description: 'Review returns a clean verdict for a harmless wording change.',
      async test(t) {
        await t.send('Review change.patch for substantive behavior regressions. This patch updates the guide heading.', {
          workspaceFiles: {
            'change.patch': [
              'diff --git a/README.md b/README.md',
              '--- a/README.md',
              '+++ b/README.md',
              '@@ -1,3 +1,3 @@',
              '-# Introduction',
              '+# Getting started',
              ' ',
              ' Run the command below from the project root.',
            ].join('\n'),
          },
        });
        t.succeeded();
        t.check(t.reply, includes(/no substantive findings/i));
        t.notCalledTool('team');
      },
    },
  ],
});
