# Implement a migration unit

## Orchestrator

1. Read `gems status --summary` and, for an interrupted attempt, `gems resume`. Choose a ready unit and dispatch it with the approved revision and path scope using `../../templates/engine-specialists.md`. The assigned implementer starts and submits the attempt.
2. When the Specialist reports the final attempt is prepared, use `*review-validation`. Show the commands and their coverage in a normal chat reply and end the turn. On explicit approval, use `*approve-validation` and resume that same attempt with its Specialist. A new attempt or changed input requires a fresh approval.
3. On a local failure, dispatch the fix under the same approved plan. On a `replan_request`, present the cause and the required plan change and record `gems replan --reason <reason> --actor gems-orchestrator`. Request a revised plan and developer approval before implementation resumes.
4. When all units have passed, read `gems handoff`. Advance with `gems advance --phase implementation --actor gems-orchestrator` only when the CLI accepts the candidate. Send the Verifier the candidate identity, package location and existing check results.

## Engine Specialist

1. Open `gems attempt start --unit <id> --actor <your-registered-agent>` before editing. Use the approved source-to-destination mapping. Apply edits and copy portable assets as bytes, then check their mapped paths and SHA-256 in one batch. Earlier units use only the planned static inspections and asset checks.
2. In the final unit, complete its planned edits and return the attempt ID to the Orchestrator for approval. After approval, run each `build` and `test` using `gems attempt run <attempt-id> --check <check-id> --actor <your-registered-agent>`. The CLI executes the approved argument list and records a log. Tests use the package produced by the build. Combine observations from shared scenarios and record the package path and candidate identity. Leave the equivalence judgment to the Verifier.
3. Write `attempts/<id>.json` with the actual check outcomes and compact evidence. Submit with `gems attempt finish <id> --actor <your-registered-agent>`. For a failed final attempt, record `failure.action` as `autofix` for a local fix within the approved mapping and paths, or `replan` for a change of strategy, scope, criteria, or ownership. Include `failure.reason`. For an autofix, reopen the affected unit or the final unit under the same approved revision, then validate the changed candidate again at final delivery.
4. If interrupted, share `gems resume` with the Orchestrator. For abandonment the Orchestrator records `gems attempt abandon <id> --reason <reason> --actor gems-orchestrator`. Use `--reconciled` after confirming the process stopped and reviewing partial files.

For legacy plans, follow the approved check schedule and record actual technical results. Use `../../templates/godot-to-unreal.md` for that engine route. Inspect raw logs around failures and retain evidence according to the approved profile.
