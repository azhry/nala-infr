# Frontend PR description template

Use this template for UI, interaction, navigation, accessibility, or responsive work. Replace every bracketed placeholder. Remove a conditional section only when it genuinely does not apply.

The PR must record observable browser evidence, not only component names or screenshots. A successful page load or static screenshot does not prove that controls, state changes, navigation, or responsive behavior work.

## Linked work

- Linear issue: [issue ID and URL]
- Parent/source issue: [issue ID and URL, or "None"]
- Design/reference: [URL, attachment, or "None"]
- Depends on / unblocks: [issue or PR IDs, or "None"]

## Review and merge order

- Delivery shape: [Single focused PR | Stacked PR | Parallel PR group]
- This PR's review position: [Standalone | PR 1 of N | PR N of N | Parallel member A/B]
- Base branch: [main or predecessor branch]
- Depends on: [PR/commit and the exact delivered behavior, or "None"]
- Review order: [Exact order, or "Any order within <parallel group>"]
- Merge order and conditions: [Exact merge sequence and prerequisite checks, or "Any order; all required checks green"]
- Parallel group: [Group name and independent members, or "None"]
- Human-verification focus: [The one journey, viewport, or interaction a reviewer should prioritize]

## Summary

- [Observable user outcome.]
- [Navigation, interaction, or data-mapping outcome.]
- [Responsive/accessibility outcome.]

## Scope

### Included

- [Routes, components, controls, states, and viewports changed.]

### Excluded

- [Nearby behavior intentionally not changed.]

## Affected journeys

Describe normal in-product navigation. Do not use direct route entry as the only evidence when a normal path should exist.

| Entry point | Navigation/actions | Expected outcome | Verified |
| --- | --- | --- | --- |
| [Homepage/login/app entry] | [Pointer and keyboard steps] | [Visible destination/state/data result] | [Desktop/mobile/both] |

## Reference fidelity

Remove this section only when no design, screenshot, HTML, or existing reference applies.

| Reference requirement | Implemented result | Evidence |
| --- | --- | --- |
| Content and example data | [Result] | [Browser observation/screenshot reference] |
| Images/icons | [Result, loading and fallback] | [Evidence] |
| Color and typography | [Result] | [Evidence] |
| Spacing and layout | [Result] | [Desktop/mobile evidence] |
| Interaction states | [Hover/focus/active/disabled/loading/error] | [Evidence] |

## Interaction coverage

List every interactive-looking control affected by the issue.

| Page/control | Action | Observable result | Automated coverage | Interactive evidence |
| --- | --- | --- | --- | --- |
| [Route and label] | [Click/type/keyboard/select] | [Navigation/UI/data change] | [Test name] | [Viewport and result] |

No-op decisions:

- Removed controls: [Control and reason, or "None"]
- Deliberately disabled controls: [Control, visible explanation, and reason, or "None"]
- Remaining no-ops: [Must be "None" unless explicitly accepted by the issue]

## Responsive and accessibility verification

- Desktop viewport(s): [Dimensions and observed result]
- Mobile viewport(s): [Dimensions and observed result]
- Keyboard: [Tab order, activation, escape/close behavior, focus return]
- Screen semantics: [Labels, roles, headings, live/error announcements]
- Contrast/focus visibility: [Result]
- Overflow/touch targets: [Result]

## Data and state behavior

- API/service operations: [Exact GraphQL/REST operations, or "None"]
- Loading state: [Observable behavior]
- Empty state: [Observable behavior]
- Error state: [Observable behavior and recovery]
- State-changing controls: [Result persisted/refetched/reverted]
- Demo/fallback data: [Why used and how it matches the reference, or "None"]

## Visual evidence

Publishing the captures as a structured embedded HTML GitHub Pull Request Artifact on this PR is mandatory before handoff. Link the artifact URL here; inline chat captures, local-only files, markdown-only screenshot lists, and images committed to the branch do not satisfy PR evidence. Associate the artifact with the implementation commit and keep generated HTML and images out of the branch. Follow `.agents/workflows/frontend.md#visual-evidence-artifact-format`; the artifact must include a top summary (branch/commit, capture timestamp, environment, data source, account alias, navigation evidence, sanitized live API responses), one capture section per screenshot with the image embedded inline, a supported claim, a provenance table (route, navigation path, branch/commit, viewport, environment, data source, account alias), and collapsible observed DOM/state details.

- Artifact: [Artifact name and URL]
- Associated commit: [Implementation commit SHA]
- Before: [Artifact/link or "Not applicable"]
- After desktop: [Artifact/link or "Not applicable"]
- After mobile: [Artifact/link or "Not applicable"]
- Embedded captures: [Capture filename, route, viewport, environment, data source (`live`, `demo`, or `fixture`), and account alias]
- Comparison notes: [Any deliberate deviation and authorization]

Link captures of the implementation itself. A supplied reference or demo/fixture
capture is not evidence that the live implementation, API, authentication, or
persisted data produced the shown state.

Keep generated screenshots and browser traces outside the repository unless the issue explicitly requires committed fixtures.

## Verification

Manual browser/setup commands must be short and safe to paste into an
interactive shell. Do not use `set -e`, `set -u`, `set -o pipefail`,
`set -euo pipefail`, `exit`, `exit 1`, or cleanup traps that call `exit`. Keep
setup separate, use at most one network request per numbered step, wrap long
commands, and keep manual evidence separate from automated checks.

| Command or browser flow | Exit/result | Evidence or assertions |
| --- | ---: | --- |
| [Unit/component command] | [0/nonzero/not run] | [Assertions] |
| [Typecheck command] | [0/nonzero/not run] | [Result] |
| [Lint command] | [0/nonzero/not run] | [Result] |
| [Build command] | [0/nonzero/not run] | [Result] |
| [Playwright/E2E command] | [0/nonzero/not run] | [Journeys and viewports] |
| [Manual desktop/mobile flow] | [Pass/fail] | [Controls and visible results] |

## Known limitations and pre-existing failures

- [Exact command, exit status, affected path, and why it is unrelated; or "None known".]

## Reviewer focus

- [Highest-risk interaction, responsive behavior, or data transformation.]
- [Specific route/component to inspect.]

## Completion self-audit

- [ ] Every issue requirement and every listed control has an implemented outcome or explicit blocker.
- [ ] All normal navigation paths work without fragment links, missing routes, or unexplained disabled controls.
- [ ] Pointer and keyboard behavior were exercised.
- [ ] Desktop and mobile verification are recorded separately.
- [ ] Loading, empty, error, success, and state-changing outcomes are covered where applicable.
- [ ] The rendered result was compared with every applicable reference requirement.
- [ ] Exact unfiltered commands and exit statuses are recorded.
- [ ] Genuine implementation screenshots are published as a structured embedded HTML GitHub Pull Request Artifact on this PR and linked from `Visual evidence`.
- [ ] Screenshots, traces, logs, and unrelated user files are absent from the diff.
- [ ] The linked Linear issue contains the completed evidence and correct handoff state.
