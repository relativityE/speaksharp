# Working Instructions for SpeakSharp

Repository-wide rules for agents, engineers, reviewers, and release operators.
Follow applicable nested instructions and the Product Owner’s current direction.

## Run Rules -- Release and Iterate

- **We test first, ask questions later.** Run the smallest safe test now. Escalate only real permission, spend, or production blockers.
- **Default to action.** When in doubt, take the highest-value reversible step. Investigate only enough to choose a path, then build and test it.
- **Validate demand before optimising infrastructure.** Prioritise genuine users signing up, completing practices, returning and choosing to pay. Keep costs low during the free pilot. Once real users start paying, review actual usage and pricing across the stack, prioritising reliable AI coaching and the highest-leverage bottlenecks; no speculative pre-launch optimisation or added gates.
- **Ship the full agreed outcome.** Batch related changes when they can be reviewed, tested, and rolled back together. Split only for a real dependency or risk. A split does not reduce the scope.
- **Finish first. Never idle.** Stay on the highest-priority outcome. If it can’t move, advance the next approved task that can, then return as soon as the blocker clears. Don’t invent side work.
- **Raise blockers within 15 minutes.** If stuck, spend at most 15 minutes trying to clear the blocker. Raise known approval, access, or dependency blockers immediately. Say what you tried, what’s needed, who can clear it, and what you’re doing meanwhile.
- **One CI engineering lane.** Core PR CI never uses partial draft or docs-only lanes. Exact prior green engineering may be reused only for an unchanged reopened PR after identity checks, or on main right after an ordinary squash merge whose identical tree the PR's own run fully tested before the merge; current review and protected merge remain separate. Cancelled upstream CI does not start another review job. The disposable J1.d/J1.e/J1.f smoke remains manually dispatchable, not an automatic CI or nightly requirement; the hosted origin check remains on main.
- **Use the existing gates.** Ask once for the distinct decisions a rollout needs. After approval, execute each authorized step as soon as its checks pass. Don’t add approval rounds or bypass protections.
- **Own the outcome through verification.** Agree on the finish line before starting. A draft, local pass, or queue entry is progress, not a handoff. If blocked, keep ownership and move the work that can proceed.
- **Verify before accepting a handoff.** Confirm the full scope, latest `main`, `pnpm quality`, and hosted CI and independent review on the exact submitted head. If the outcome is live behavior, require live proof. Return incomplete work without marking it done.
- **Time-box investigation.** If another check won’t change the next decision, switch approaches or record the limitation and move on. Don’t defer defects that violate the agreed acceptance criteria.

## Where to Look

- [Documentation portal](./product_release/README.md): authoritative homes and precedence.
- [Release status](./product_release/RELEASE_STATUS.md): current release, blockers, and evidence. Verify moving SHAs and live state before quoting them.
- [Quality](./product_release/QUALITY.md): test recipes, runners, evidence and freshness requirements.
- [Release process](./product_release/RELEASE_PROCESS.md): exact-source approvals, production workflows, rollout, rollback, and gates.
- [Operations and security](./product_release/OPERATIONS_AND_SECURITY.md): credentials, environments, and operational controls.
- [Tester operations](./product_release/TESTER_OPERATIONS.md) and [tester guide](./product_release/TESTER_GUIDE.md): synthetic accounts, live proof, and tester instructions.
- [Protected PR merge](./.agent/workflows/pr-merge-workflow.md): branch, review, and merge procedure.

Current contracts outrank archived evidence. A green test cannot override product, security, privacy, or data-integrity requirements. Check the responsible source and actual GitHub state before escalating; don’t assume an unavailable local credential blocks an approved hosted workflow.

## Authority and Safe Changes

- Get explicit Product Owner authorization for each applicable protected action: merges, migrations or repairs, production deployments, activation or billing changes, tester invitations, live proof, production writes or destructive cleanup, and changes to protected settings.
- A read-only check, dry run, or code merge does not authorize the next operation. Use the documented inputs and exact current source. Check the workflow trigger and guards before describing its effects.
- The disabled Edge release caller matches a push that changes `backend/supabase/functions/**`, `backend/supabase/config.toml`, or `backend/supabase/import_map.json`. A push without an Edge trigger path does not start that caller. A matching push does not deploy Edge.
- Never extract, print, or copy secret values. Check names and scope only; use credentials in their approved workflow and environment. Never rely on masking to make a disclosure safe.
- Inspect `git status` and the branch before editing. Preserve other work. Use `rg` for searches and `apply_patch` for manual edits. No destructive cleanup, hard resets, broad restores, or migration repairs without exact authorization.
- Reproduce the failure at the responsible boundary, fix the complete cause, then verify the original case and regression. Prefer a forward fix; use a rollback or revert only for authorized incident containment.

## Testing and CI

- Run focused checks while developing. Run full `pnpm quality` on the completed exact source **before triggering hosted CI**. It includes repository-wide lint, TypeScript, and the banned-directive check; changed-file lint is not a substitute.
- Match evidence to risk. Use a focused check for copy or visuals, a complete path for behavior, and isolation, failure-path, and cleanup proof where production data or permissions are at risk. Don’t repeat proof that’s still valid.
- Use registered repository commands and workflows. Draft checks are feedback only. Before merge, the full required CI lane and independent review must qualify the exact current head. Skipped, absent, stale, or still running is not green.
- Reuse full CI only through the protected exact-tree refresh path: strict protection stays on, the patch and tested integration tree are identical, and the original run/attempt and its artifact digest verify. Current report, merge qualification, and independent review must attest reuse. Main's first run after an ordinary squash merge may carry the PR's evidence under `scripts/lib/ciMergedEvidence.mjs`: build, scans, review and merge qualification still run, main names the exact source run, releases re-derive it or hold, and the record says `carried`, never executed. Any doubt runs everything.
- Apply the release artifact freshness rule in [Release Process](./product_release/RELEASE_PROCESS.md). Don’t substitute a diagnostic, local result, or an old build’s pass for current release proof. A browser that couldn’t launch is not browser evidence.
- Treat review screenshots as temporary unless the PO approves a durable use; use the approved one-day artifact route.

## Pull Requests, Merge, and Branch Hygiene

- Branch from current `main`. Use coherent PRs, not one per edit. Sequence merges only where dependencies or shared gates require it.
- Use `Refs #<issue>` for an intermediate PR; use `Closes #<issue>` only when all acceptance criteria are met. Keep the parent open while accepted work remains.
- Group related in-scope review fixes, verify them, and resolve review threads before merge. Track unrelated findings separately.
- No direct push or admin bypass. Squash through the protected gate only after exact required checks pass and the PO authorizes the merge. A merge doesn’t prove deployment.
- Don’t restore a merged branch or rewrite its history. Before closing an unmerged branch or PR, reconcile its requirements and preserve substantial unique work.

## Live Proof and Test Accounts

- Prefer the existing approved hosted test path. Don’t create duplicate fixtures. Reuse maintained accounts only for ordinary auth or tier checks that don’t consume state.
- Don’t reset, delete, or mutate maintained accounts unless the exact approved test restores that state. Use authorized run-owned fixtures for fresh signup, unused samples, checkout, or destructive cases.
- Scope reads and cleanup to the run’s synthetic identifiers. Require a post-cleanup zero-result check; a cleanup attempt or a green workflow is not proof of zero residue.
- Report the exact source or served identity, assertion, test environment, and limits. Keep actual customer content and secret values out of evidence.

## Speech-to-Text Integrity and Readiness

- Lock one engine at Start through save, retry, recovery, or confirmed discard. A change applies to the next recording. Never silently fall back or hand off during a take.
- **Private** is the only customer transcription engine; internal tokens are not labels. Cloud is not a customer engine or entitlement. Require visible intent and truthful progress for Private model downloads.
- Use only persisted, verified attribution for engine-specific conclusions. Preserve recoverable work and an actionable retry on save failure; an attribution-only failure must not offer to delete a saved transcript.
- Signals observe; flags control. A selector is not readiness proof. Use the shared `data-app-visible-ready` helper for browser readiness and route-specific interactive controls for the journey. `data-app-ready` alone proves only boot/render.

## Documentation and Blockers

- Follow the [documentation portal](./product_release/README.md) when updating guidance. Keep release status and run IDs out of this file; put temporary plans in issues or PRs. Don’t rewrite a binding product promise to match defective code.
- Lead a blocker report with the impact, the precise missing evidence or decision, who can clear it, and what moves now. Cite the decisive check. If no authorized step can move, set a follow-up and resume when the blocker clears.
