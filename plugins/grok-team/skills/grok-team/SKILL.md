---
name: grok-team
description: Use when asked for Grok or brainstorming, making a consequential design choice, stalled in unnecessary complexity, delegating independent implementation slices, or seeking an independent review that can change a decision.
---

Use the connected `grok_dev`, `grok_review`, or `grok_advisor` MCP server. Call its `call_tool` with `toolName: "team"` and one `input` action. If the server is unavailable, explain that once. Use the local service with its configured network route to Cursor.

## Choose a role

Honor an explicit request for a Grok role. Use the following criteria when choosing a role yourself.

- **Advisor.** Call whenever the user asks to brainstorm or an important idea requires a consequential choice. Call when progress stalls in repeated investigation, avoidable complexity, or a constraint the coordinator introduced. Ask for the simplest viable next step and which constraints actually apply. Give the facts and the decision before sharing a preferred answer. Repeat only when a new fact changes the choice. Routine decisions stay with the coordinator.
- **Review.** Use one independent pass on a concrete diff when it could change acceptance, for example a risky behavioral change or a regression that existing checks would miss. Send the exact candidate and acceptance criteria. If asked to review current Git changes without a specified diff, choose the candidate with Codex's Git tools: dirty worktree versus HEAD, or a clean branch versus its merge base with the relevant base ref. Skip an empty target. Routine edits and checks stay with the coordinator. Codex independently checks work authored by Grok Dev.
- **Dev.** Assign a concrete slice with acceptance criteria to `dev`. Bring in `dev2` and `dev3` only when independent slices benefit from parallel work. The first submission starts each member's conversation. Keep the same member for progress, feedback, and follow-up assignments that need its context. Give each parallel writer a separate existing worktree of the same Git repository and its own file ownership. Check tracked and untracked changes before handing off writes. Include the member's alias and relevant teammates' aliases and responsibilities in the brief so they can address each other.

## Operate the task

- Generate one random `scope` per task and keep it in the chat across roles and follow-ups. The coordinator owns the shared Advisor conversation and Codex inbox. For a separate consultation, a native Codex subagent generates its own `scope`. Keep a stable absolute `workspace` per member. Use a unique `request` for each new turn. Retry an uncertain submit with the same arguments, including `scope`, `request`, and `member`.
- Submit `{action: "submit", scope, request, workspace, brief}`. For a projectless Codex chat, use an approved workspace for the task. Add `member: "dev2"` or `"dev3"` when assigning that Dev. Include one outcome and references instead of a full transcript. Set `timeoutSeconds` when the task needs a deadline.
- Check `{action: "status", scope, request, wait: 20}` when the result matters. Reuse the Dev `member` for status, result, cost, and cancellation. Use reported progress to decide whether more waiting is useful. Follow `nextOffset` with `result`. For `resultIncomplete`, start reading at offset zero. Use `cost` only when session cost is needed.
- Ask Review for structured findings when another step needs to consume them. Read them with `{action: "result", scope, request, includeReview: true}`. The plain reply remains available.
- Use `cancel` to stop work. `busy` or `limit` starts nothing. When a send is `unknown`, check the same request so the service can reconcile it with SDK events. Inspect partial edits after `interrupted`. For `session_lost`, use a new request with `fresh: true` and include the context the new conversation needs.
- Use `message` with `scope`, `to`, and a short `brief` to share a dependency, interface change, or blocker. Address the exact member, such as `dev2`. Use `{action: "inbox", scope, to: "codex", after}` to read mail for Codex. Sending mail stores it for a recipient to read during a turn. Codex starts any follow-up turn.
- Verify edits and run relevant checks. Reuse the same scope and member with a new request when continued work benefits from the conversation.
