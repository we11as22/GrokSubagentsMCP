# Working on Grok Subagents MCP

- Use Node.js 22.13+ and Python 3.11+. Run `npm test` before publishing changes. The tests use an offline SDK runner over loopback and temporary Codex configuration.
- Keep the three SDK profiles and their small tool adapters in `agents/`. Put shared model loading in `lib/roles.mjs`, the MCP input schema in `lib/tool.mjs`, and task routing and SQLite state in `lib/team.mjs`.
- Preserve request idempotency, task-scoped mail, SDK continuation per scope and member, and the shared checkout write lock. Keep Dev sandboxed and Review and Advisor read-only.
- Keep Advisor available for consequential decisions and stuck coordinators. Reserve Review for independent checks that could change acceptance. Use `agent-sdk eval --list` for offline discovery and run the live evaluator suites deliberately with separate state.
- Keep `.state/`, `config.local.json`, `models.local.json`, and credentials out of commits. Use temporary directories for installer tests. Live login, service restarts, and changes to user-level Codex configuration are separate from local verification.
- Update [the architecture reference](docs/architecture.md) when MCP actions or session behavior change. Keep the default installation path in [the README](README.md).
