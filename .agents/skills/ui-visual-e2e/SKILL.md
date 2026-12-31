---
name: ui-visual-e2e
description: Runs Playwright-based visual and interaction checks with separate implementation and optional reference captures with provenance. Use when a Nala Infr frontend task requests browser/E2E verification, visual evidence, or a demo-reference comparison.
---

# UI visual E2E verification

## Quick start

1. Read the task contract, `.agents/workflows/frontend.md`, relevant `.agents/knowledge/` files, and the manual-test-verification skill.
2. Confirm the running application URL and port from the task, project knowledge, or the actual process. For the Tauri desktop shell, capture the genuine native window; for a browser-only preview, use the documented Vite dev server at `http://localhost:5175`.
3. Reuse a suitable Playwright test when present. Otherwise create a task-specific test outside the repository or as a scoped test change authorized by the task. Use the requested viewport and record it.
4. Complete the UI account preflight only when the project documents an authentication flow and test account. Load test credentials only through the allowlisted non-printing lookup; never source `.agents/.env`, print credential values, or place credentials in reports, traces, or screenshots. For the bootstrap Nala Infr shell there is no sign-in flow; record the account as `none` and the preflight as not applicable.
5. Run the documented frontend checks and the focused visual/interaction test. Record exact commands and exit statuses.

## Evidence rules

- Capture the genuine implementation route or native window. Never substitute a supplied reference, standalone HTML page, demo route, fixture, mock, or edited/composited image for the implementation.
- Label demo or fixture captures separately and state that they support presentation only, not live API, authentication, or persistence.
- Capture desktop and narrow/mobile widths when responsive behavior is in scope. Inspect hierarchy, spacing, typography, colors, content, and overflow.
- If the route is empty or returns an error, capture that genuine state when useful and report what it shows. Do not invent records.
- If the route, account, browser, WebView2, or capture path is unavailable, report the exact blocker.

## Mandatory PR artifact publication

- Before PR handoff, publish the genuine implementation screenshot(s) as one self-contained embedded HTML GitHub Pull Request Artifact on the PR, associated with the implementation commit. Build a single `.html` document outside the repository with inline base64 PNGs and embedded CSS, then run `gh pr-artifact publish <PR URL> <evidence.html>` (or `--body-file <evidence.html> --name "<title>" --type embedded_html`) using the official `github/gh-pr-artifact` extension (installing it if missing) or GitHub's documented API/UI flow so it is stored as an `embedded_html` artifact.
- The artifact must follow the structured format in `.agents/workflows/frontend.md#visual-evidence-artifact-format`: a top summary with branch/commit, capture timestamp, environment, data source, account alias, navigation evidence, and sanitized observed API/IPC responses; one capture section per screenshot with the inline image, supported claim, provenance table (route/window, navigation path, branch/commit, viewport, environment, data source, account alias), and collapsible observed DOM/state details.
- Keep screenshots and HTML outside the repository; never commit them to the branch or substitute inline chat images, local file paths, or markdown-only screenshot lists for the PR artifact. Redact credentials, tokens, cookies, and sensitive values. Link the published artifact URL, associated commit, and embedded capture list in the PR description's `Visual evidence` section. If required screenshots are missing or artifact publication fails, mark handoff blocked and report the exact blocker.

## Output

Return the published artifact name and URL (or exact publication blocker), screenshot paths, verified viewports and route/window state, branch and commit, environment and data sources, account preflight result, observed values, and any live-boundary limitations. Keep credentials, session tokens, and unrelated diagnostics out of the handoff.
