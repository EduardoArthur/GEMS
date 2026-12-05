# Implement a migration unit

## Orchestrator

1. Read `gems status` and, for an interrupted attempt, `gems resume`. Choose a ready unit and dispatch it with the approved revision and path scope using `../../templates/engine-specialists.md`. The assigned implementer starts and submits the attempt.
2. Have the Specialist record the first playable observation before opening later units. When the final attempt is prepared, use `*review-validation`. Show the single build and test commands and their scenario coverage in chat. On explicit approval, use `*approve-validation` and resume the same attempt.
3. Route each failure by what GEMS records:
   - `environment_block`: the build or test could not run on this machine (missing executable, export template, SDK or license). Show the developer the summary, correct the machine or `migration-environment.json`, run `gems env check`, and dispatch a new final attempt. The plan and the passed units stay as they are.
   - A code, import or test failure: dispatch a focused fix under the approved plan.
   - `repair_block`: the same failure repeated after a correction, or the unit failed three times. Report the summary and latest evidence and end the correction cycle. Use `gems attempt allow-retry --reason <reason> --actor gems-orchestrator` only after the developer authorizes another correction with new information.
   - A real scope, criteria or strategy change: explain it to the developer, then use `gems replan`.
4. When all units have passed, read `gems handoff`. Advance with `gems advance --phase implementation --actor gems-orchestrator` only when the CLI accepts the candidate. Send the Verifier the candidate identity, package location and existing check results.

## Engine Specialist

1. Open `gems attempt start --unit <id> --actor <your-registered-agent>` before editing. Use the approved content mappings. Copy portable files byte-for-byte and retain the source layout, placements, frame data and event routing through native imports or adaptations. Surface issues with the mapped original to the Orchestrator before substituting anything. Use static inspections and asset checks for ordinary units.
2. In the first playable unit, use the normal editor or development entry point for one short session. Record the stage, action, original resources exercised and actual result in an evidence file for `playable-observation`. If the session cannot be observed, report the blocker. The final unit owns the build and executable test commands.
3. In the final unit, return its prepared attempt ID for approval. Run the single approved `build` followed by the single approved `test` using `gems attempt run <attempt-id> --check <check-id> --actor <your-registered-agent>`. The test covers the planned scenarios on that build. Stop after a failed command. Its result carries `failure_class` and a short `summary` of the log: start from the summary and open the raw log only around the lines it cites.
4. Write `attempts/<id>.json` with actual outcomes and compact evidence and submit with `gems attempt finish <id> --actor <your-registered-agent>`. For a code, import or test failure, record `autofix` for a local fix or `replan` for a substantive approved-scope change, with the cause in `failure.reason`. Reopen only affected units and use a new validation attempt if the candidate changed. GEMS records an environment failure itself and returns it to the Orchestrator; do not change code or the plan to work around it.
5. If interrupted, share `gems resume` with the Orchestrator. For abandonment the Orchestrator records `gems attempt abandon <id> --reason <reason> --actor gems-orchestrator`. Use `--reconciled` after confirming the process stopped and reviewing partial files.

For legacy plans with inline commands, follow the approved check schedule and record actual technical results. A launch permission failure (`EPERM` or `EACCES`) in such a plan can be retried once with `--retry-launch` after the environment is corrected. Use `../../templates/godot-to-unreal.md` for that engine route and retain evidence according to the approved profile.
