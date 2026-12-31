# Frontend workflow

Apply this workflow to new or changed UI, including fixes to an existing screen.

## Delegation

Spawn a dedicated frontend implementation subagent. It owns implementation, interaction testing, responsive verification, commit, push, and PR handoff. An exploration/research subagent may provide context, but never substitutes for this required implementation subagent; the primary agent must not perform the implementation itself. Before spawning, verify that the delegated environment can access the intended worktree and required repository tools. If that check fails, do not start the implementation run. If a delegated worker stalls, re-dispatch it or report the blocker; the primary may review and deliver, but must not edit implementation files unless the user explicitly waives delegation.

Screenshot capture of the actual implemented UI is authorized by default for frontend implementation and visual-verification work, subject to higher-priority policy. Pass that authorization and scope to the implementation agent. Do not ask the user to authorize an in-scope screenshot again. This covers read-only viewing and capture of the real app route, but does not expand permission for sign-in, state changes, sensitive data, or external communication beyond the task's scope.
- Before spawning the implementation subagent, verify that its environment can access the worktree and required repository tools. If that preflight fails, fix the environment or report the blocker before implementation.
- If the subagent stalls, re-dispatch it or report the blocker. The primary agent may review and deliver, but must not edit implementation files unless the user explicitly waives delegation.

## Implementation

- Reproduce supplied designs closely and use meaningful demo data when real data is unavailable.
- Treat supplied HTML, screenshots, and mockups as immutable visual reference material. Preserve HTML in the task description verbatim, and translate its observable requirements into a checklist before coding: content, images, colors, typography, spacing, responsive layout, and interaction states.
- When the reference contains example content, the no-real-data/demo state must render that content faithfully. Do not silently replace required images, cards, rows, or labels with empty states, placeholders, or a different data shape.
- Implement all interactions represented by the reference or existing page.
- Do not leave clickable-looking buttons, links, tabs, date controls, menus, modal actions, filters, or exports as no-ops. Implement them, remove them, or deliberately disable them with an explanation.
- Make state-changing controls update an observable UI or data outcome, not only their visual styling.
- Convert the product brief into explicit visual acceptance criteria before coding. Treat named page models, navigation structures, content types, typography, responsive behavior, and interaction states as acceptance criteria.
- Brand inspiration must not override explicit product requirements from the brief or project contract.

## Acceptance

- **UI account preflight evidence is required before browser screenshots or user handoff when the app has an authentication flow.** Read `.agents/knowledge/` for the documented test account and runtime defaults, load only the needed credential through the manual-test-verification skill's allowlisted non-printing path, and sign in through the actual running UI. Record the account alias, actual app route/window state, authentication evidence, outcome, and exact blocker if it fails. A visible login page or API-only login does not satisfy this check. For the bootstrap Nala Infr desktop shell there is no authentication flow yet: record the account preflight as `not applicable — local desktop shell has no sign-in flow`, account alias `none`, and do not invent a login. If a later issue adds authentication, update project knowledge and this preflight before UI work.
- Add regression coverage at the correct seam for each new or repaired interaction.
- Verify interactions and responsive behavior with focused automated checks and live UI observation when required. Follow `AGENTS.md` for computer-use authorization and consult the documented local account before requesting a user sign-in. Authorization already granted for this task remains active across turns and handoffs; do not ask the user to repeat it unless they revoke it or change its scope.
- Run the implementation and capture its actual app route. Show the genuine screenshot inline to the user and record the route, branch or commit, viewport, environment, data source (`live`, `demo`, or `fixture`), and the claim it supports. Never substitute the supplied reference, standalone HTML such as `capture.html`, a demo route such as `?demo=1`, fixtures, mocks, stubs, or a synthetic/composited image for the real implementation screenshot. Do not invent records when live data is empty. If the live API returns an empty or error state, capture the genuine UI when useful and report what the state means. Demo or fixture captures support presentation only and do not prove live API, authentication, or persistence behavior. If the real UI cannot be captured, report the exact blocker and do not substitute another image.
- Mandatory PR artifact: before handoff, publish every genuine implementation screenshot—and any separately labeled demo-reference captures—as a single self-contained embedded HTML GitHub Pull Request Artifact on the PR, following [Visual evidence artifact format](#visual-evidence-artifact-format). Link the artifact in the PR description's `Visual evidence` section. Inline chat screenshots, local files, markdown-only screenshot lists, and screenshots committed to the branch do not satisfy this requirement. If capture or artifact publication is unavailable or fails, report the exact blocker and stop handoff.
- Exercise every relevant control and assert its expected visible/data result; include open/close, navigation, filtering/date changes, editing/deleting, exports, and error/empty states when present.
- Record focused test results and identify pre-existing failures separately. Only call a command successful when it exited zero; a build or lint failure elsewhere in the repository must be reported as a blocker, not as a passing verification result.
- Before staging and handoff, inspect `git status --short`; do not commit generated screenshots, browser artifacts, temporary logs, or unrelated user files.
- Explicitly review readability, typography scale, alignment, page hierarchy, and whether every summary block communicates a meaningful product state—not only DOM presence and overflow metrics.

## Visual evidence artifact format

Build the artifact as one self-contained HTML document outside the repository and publish it with `gh pr-artifact publish <PR URL> <evidence.html>` (or `--body-file <evidence.html> --name "<title>" --type embedded_html`) so GitHub stores it as an `embedded_html` artifact associated with the implementation commit. Embed each genuine screenshot inline as a `data:image/png;base64,...` image with embedded CSS; do not rely on local paths, external image hosts, or separate markdown attachments. Keep the HTML and PNG files out of the branch.

The document must contain:

1. **Top summary** — issue or task title, branch and commit, capture timestamp (UTC), environment (actual app URL, ports, proxies, or deployed environment), data source (`live`, `demo`, or `fixture`) with an explicit statement when any capture is not live, documented account alias (never credentials), navigation evidence for each capture (for example `signed in at /login -> Projects -> Open app tile -> route`), and a table or details block of the sanitized live API responses observed during capture (HTTP status, timestamp, relevant fields only; omit tokens, cookies, and secrets).
2. **One capture section per screenshot** — visible capture filename, inline screenshot image, and a highlighted **Supported claim** stating the exact observable values or requirements the capture proves.
3. **Per-capture provenance table** — Route, Navigation path, Branch / commit, Viewport (`WIDTHxHEIGHT`), Environment, Data source, and Account alias.
4. **Observed DOM/state details** — a collapsible block with the actual rendered values used for the claim (headings, counts, labels, titles, empty/error states, overflow or forbidden-value guards, and any browser errors or limitations).

Capture each required state, including the empty/no-data state when relevant, and include desktop and mobile captures when responsive behavior is in scope. Put demo-reference captures in separately labeled sections and state that they support presentation only, not live API, authentication, or persistence behavior. Redact credentials, tokens, cookies, and sensitive values from all HTML, payload excerpts, and screenshots.

## Handoff

Stage only intended files, commit, push, and open or update the PR. Publish the required structured screenshot artifact on that PR and link the artifact URL, associated commit, and embedded capture list from the PR description's `Visual evidence` section before handoff. Link the PR URL to the related work item when applicable. If required screenshot capture or artifact publication fails, do not mark handoff complete; report the exact blocker.

## Reusable visual and E2E verification

For frontend tasks requesting authenticated browser/E2E evidence or a comparison with the `?demo=1` reference, invoke the `ui-visual-e2e` skill. The verifier checks for suitable existing Playwright coverage and creates or extends a task-specific test when needed. It uses the verified implementation route, captures the actual UI and demo reference separately at one viewport, and returns route, branch/commit, environment, data-source, authentication, and screenshot provenance. Keep the visual comparison separate from claims about live API behavior or persistence.
