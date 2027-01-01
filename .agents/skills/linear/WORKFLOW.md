# Prepare and start a Linear implementation

Use this workflow when asked to analyze an implementation ticket, settle its decisions or preparation, break it down, or start implementation. Execute only the stages covered by the request. Routine tracker edits and status lookups use the ordinary Linear skill workflow.

Use the Linear connector or authorized API for tracker operations. Use the Linear browser UI only when the user requests it or the connected tools cannot provide required information. Product UI verification follows the authorization rule in `AGENTS.md`; pass the user's authorization and the required evidence provenance to delegated agents.

## 1. Analyze with a dedicated agent

Assign one agent to read the issue, comments, linked work, and the relevant repository instructions. Use supplied screenshots or recorded UI evidence when it informs behavior, and trace the relevant code, contracts, data, and tests. The analyzer's job is to establish facts. It reports the current and expected behavior, ownership boundaries, dependencies, evidence links, and unresolved choices. Label inferences and unrun checks explicitly. Give this read-only brief to the coordinator.

## 2. Settle decisions and prepare with a different agent

Assign the decisions and preparation to an agent other than the analyzer. Pass the analysis brief and source references. The second agent checks material assumptions, identifies the choices that change user-visible behavior, architecture, data, or acceptance, and recommends an option with concrete tradeoffs. Reuse decisions the user already made. Send genuinely scope-changing or blocking choices to the coordinator to resolve with the user. Choose routine defaults and record them.

Record settled decisions and remaining blockers in the human issue description, following the repository's required headings and preserving supplied references. Establish the implementation contract by naming the data and service boundaries, specifying behavior and examples, identifying real fixtures, and writing copy-paste verification with expected results. Mark each preparation item as verified, ready to run, or blocked and say why. Keep actual observations separate from expected results. Save the agent-facing comment through the delivery workflow.

## 3. Split by review and verification

Keep one ticket when a reviewer can verify one coherent outcome. Create child tickets when work has distinct deliverables or verification boundaries, such as a worker writing durable records and an API consuming them. Stop splitting when each ticket has a clearly observable result, a focused manual check, and one meaningful review. Keep regression and acceptance coverage with the behavior it proves unless a separate test change has its own delivery requirement.

Use the parent for the shared decisions and checklist. Give each child its own scope, repository, dependencies, acceptance steps, and review and merge order. Link blockers and consumers in Linear. When a dependency spans repositories, record the exact schema or contract handoff and the verification condition in both tickets. The coordinator can prepare and track a blocked child ticket. Record the specific dependency gate that must be met before its implementation session can start.

## 4. Verify the handoff and start the implementation model

Re-read the saved Linear descriptions and agent comments through the tracker and follow the repository's readiness gate and delivery preflight. Before implementation, confirm the required decisions are settled, the child and dependency links match the plan, and the first unit can start.

### Final implementation checklist

After the Linear description and agent comment pass the readiness gate, and immediately before implementation starts:

1. Turn the user's authorized requirements and settled implementation contract into a concise checklist of implementation outcomes only. Each item describes the behavior or artifact that must exist when implementation is complete, and names the evidence (such as a command, file check, API response, or other concrete artifact) and expected result. Include every in-scope implementation requirement; do not make workflow tasks such as tracker reads/updates, branch or PR operations, checklist display/tracking, or running commands into checklist items. Keep those in workflow controls and use commands as evidence.
   - **Technical-detail gate:** derive each item from confirmed code findings. Name the real path and implementation seam (function, type, query, schema, API field, component, or equivalent), the exact change and data/control-flow behavior, and relevant compatibility, ownership, nullability, error, or state behavior. Split distinct changed layers into separate verifiable items when appropriate. Pair each item with a targeted test/artifact and the assertion or response it must prove. A broad end-state or generic `tests pass` evidence is insufficient.
2. Put the checklist under `### Definition of Done` within `## Implementation Manual Test and Verification` in the human issue description. Keep the four required top-level headings, preserve supplied references verbatim, and avoid duplicating or weakening existing acceptance criteria.
3. Save the description and re-read it through Linear. Confirm the checklist is present verbatim, each item is independently verifiable, and no unresolved decision is disguised as an acceptance result.
4. Show the identical checklist to the user immediately before creating or activating implementation work, delegating, or editing source. This is a visibility step, not a permission request. Proceed without waiting for approval when the task is already authorized.
5. Follow the implementation outcomes item by item. Track each as pending, in progress, done, or blocked, and keep its status and evidence aligned in the Linear description and user-facing progress. Do not mark an outcome done until its verification passes. Continue until every outcome is done. If an outcome is concretely blocked or needs human follow-up, stop and report that item, the exact reason, and what the user must provide or decide; do not skip it or report the task complete.

Pass the exact issue URL, repository, dependency gates, contracts, and checklist to the implementer.

Launch GPT-6 Luna Max or DeepSeek V4.1 Flash sessions in dependency order. Start only the unblocked children. For a sequential child, wait until every prerequisite has passed its recorded handoff gate, then re-read the child and its blockers in Linear before launching a fresh session for that child. A handoff gate may require a merged PR, a published contract, or a verified migration, as recorded on the tickets. Leave blocked children queued in Linear. Do not pre-launch an implementation session for a blocked child to wait, monitor, or do preparation. Launch in parallel only when the children are independent and ready.

Start each authorized implementation unit with **GPT-6 Luna Max** or **DeepSeek V4.1 Flash** after readiness and dependency checks. For a requested new Codex session, configure `create_thread` with `model: "gpt-6-luna"` and `thinking: "max"`. For agent delegation, use `model: "gpt-6-luna"` and `reasoning_effort: "max"`, or use `model: "opencode/deepseek-v4.1-flash-free"` for DeepSeek V4.1 Flash on the supported launch tool. The analysis and decisions agents do not need this model. An explicitly requested implementation model overrides the default. If the authorized launch surface cannot select the required model and effort, report the launch blocker and keep the ticket ready. Do not silently substitute a model or use an existing current session to imply the launch happened.

Link the implementation session or PR where appropriate and report which units started, which depend on a handoff, and which live checks remain pending.
