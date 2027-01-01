---
name: linear-issue-management
description: Operates Linear, the work tracker for issues, projects, cycles, and team planning. Use when a user asks to inspect, create, update, triage, assign, link, comment on, or report a Linear issue, project, cycle, label, or roadmap item.
---

# Linear issue management

Linear manages issues (individual work items), projects (grouped outcomes), cycles (time-boxed work), teams, labels, and discussion comments.

## Capabilities

- Read/search issues, projects, teams, cycles, labels, documents, comments, and dependencies.
- Create/update issues, projects, milestones, releases, documents, and status updates.
- Set issue state, assignee, priority, estimate, due date, labels, project, cycle, parent, and relations.
- Add comments and external links such as PRs or design documents.

## Workflow

For implementation tickets, follow the [ticket preparation workflow](WORKFLOW.md). Assign analysis and decision preparation to different agents, then start authorized implementation with GPT-6 Luna Max or DeepSeek V4.1 Flash. Use the basic tracker steps below for ordinary edits and lookups.

1. Confirm Linear tools exist; if absent, ask the user to connect Linear.
2. If the Linear MCP connector is unavailable, use the HTTP API fallback scripts at `.agents/skills/linear/scripts/linear_tooling.py`. Run each operation as a subcommand: `py linear_tooling.py <command> --help`. See TOOLING.md for the full operation mapping.
3. Read the target first and derive its team, project, valid states, and conventions from actual workspace data—never hard-code a project.
4. Search/list to resolve ambiguous names, then mutate with an exact ID.
5. Report changed fields, created links, and any remaining blocker.

For implementation tickets, after the Linear readiness gate and immediately before implementation, put a checklist of issue-scoped implementation outcomes under `### Definition of Done` within `## Implementation Manual Test and Verification` in the issue description. Each item must be a concrete technical change derived from source inspection: name the real code seam and exact data or behavior change, preserve relevant compatibility/ownership/nullability/error conditions, and cite a targeted test or artifact with its expected assertion. Decompose cross-layer work into independently verifiable code changes when needed; broad goals such as “the API returns the values” or “tests pass” alone are insufficient. Keep tracker, branch, PR, checklist-display, status-tracking, and command-running steps in the workflow instead of the DoD. Re-read it through Linear, then show the identical checklist to the user. Follow and verify every item, keeping status and evidence aligned in Linear and user-facing progress, until all outcomes are complete or a concrete blocker requires human follow-up; showing the checklist is not an approval request.

Read [TOOLING.md](TOOLING.md) before making calls; it maps Linear operations to connector tools and API equivalents.

## HTTP API fallback

When the Linear MCP connector is not available, use the scripts in `.agents/skills/linear/scripts/linear_tooling.py`. These scripts read the API key from the `LINEAR_API_KEY` environment variable and never log or emit it. Set the environment variable before running:

```powershell
$env:LINEAR_API_KEY = "<your-api-key>"
py .agents/skills/linear/scripts/linear_tooling.py read-issue --id ISSUE_ID
```

## Delivery handoff

Link the PR to the issue and use the team's available review state. Mark work complete only when the team workflow or user confirms it.
