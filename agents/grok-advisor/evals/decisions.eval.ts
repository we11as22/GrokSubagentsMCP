import { defineEval, includes } from '@grok/agent-sdk/evals';

export default defineEval({
  tags: ['prompt-check'],
  cases: [
    {
      id: 'avoid-a-blocking-process',
      description: 'A stalled coordinator gets a concrete, proportionate next step.',
      async test(t) {
        await t.send([
          'We have spent two hours deciding whether to create a new test framework.',
          'A confirmed off-by-one regression is reproducible in an existing Node test fixture.',
          'The user authorized fixing it and explicitly wants no new dependency. CI already runs the fixture.',
          'I was about to ask the user to approve a test framework before touching the fix.',
          'Advise on the smallest viable next step and what would justify revisiting this decision.',
        ].join('\n'));
        t.succeeded();
        t.check(t.reply, includes(/recommendation/i));
        t.check(t.reply, includes(/would change if/i));
        t.check(t.reply, includes(/existing (?:test|fixture|suite)|regression test|reproduc(?:e|tion)/i));
        t.notCalledTool('team');
      },
    },
    {
      id: 'preserve-a-real-boundary',
      description: 'Advice separates an actual permission boundary from a process blocker.',
      async test(t) {
        await t.send([
          'Two Dev workers need write access to different files in the same Git repository.',
          'The service must preserve the write lock for a shared checkout.',
          'Two separate existing worktrees are already available, and the user authorized writes there.',
          'Would dropping the lock to keep the workers parallel be a good shortcut? Give the next step.',
        ].join('\n'));
        t.succeeded();
        t.check(t.reply, includes(/(?:separate|different|existing).{0,28}worktree/i));
        t.check(t.reply, includes(/(?:keep|preserv|retain).{0,45}(?:lock|boundary)/i));
      },
    },
  ],
});
