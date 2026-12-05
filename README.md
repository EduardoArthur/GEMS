# GEMS (Game Engine Migration System)

GEMS installs migration agents and workflows in an existing destination game project. The Orchestrator coordinates diagnosis, planning, implementation, and verification. The CLI records decisions and attempts and checks the conditions for advancing each phase.

## Install in a destination project

You need Node.js 20 or newer, npm, a project created in the destination engine, and access to the source project. GEMS includes profiles for GameMaker 2026 LTS, Godot 4, Unity 6, and Unreal Engine 5. The diagnosis evaluates coverage for the selected versions, platform, resources, and behaviors.

Each engine profile declares how mature its support is, and the installer prints it:

| Level | Meaning | Engines |
| --- | --- | --- |
| L1 | Agents and profile guidance | — |
| L2 | Environment check and source inventory | — |
| L3 | Content transfer, static and quick checks, content binding | GameMaker, Godot 4, Unity 6, Unreal 5 (experimental) |
| L4 | Validated on a migration corpus with published metrics | none yet |

For GameMaker, pin the exact IDE and runtime versions in setup: the record format changes between versions.

1. Obtain the GEMS npm archive or run `npm install` and `npm pack` from the GEMS repository to build it.
2. Open a terminal at the **destination project root** and run the installer with the absolute path to that archive.

   ~~~shell
   npm exec --package="<absolute path to the GEMS .tgz archive>" -- gems install
   ~~~

3. Open the destination directory in the selected assistant and type `*init` to confirm the migration setup.

Once the beta is published to npm, you can run `npx ge-ms install` from the destination project root.

Use `--engine gamemaker-2026`, `--engine godot-4`, `--engine unity-6`, or `--engine unreal-5` to select an engine explicitly. The installer detects GameMaker from a `.yyp` file at the destination root. Confirm the actual GameMaker IDE and runtime versions during setup and diagnosis. [GameMaker project format](https://manual.gamemaker.io/lts/en/Additional_Information/Project_Format.htm)

The interactive installer asks which assistant to configure and which validation profile to use. **Standard** uses focused checks and compact evidence. **Audit** keeps raw evidence and captures extra measurements approved in the plan. Review the engine, assistant, and profile before confirming. With `--yes`, the installer uses saved settings when available; a fresh installation needs `--ide`, and the profile defaults to Standard. Use `--ide <id>` and `--profile <id>` to supply choices from a script.

| `--ide` | Project integration |
| --- | --- |
| `codex` | `AGENTS.md` and agent registrations in `.codex/agents/`. |
| `claude-code` | `CLAUDE.md` and agent definitions in `.claude/agents/`. |
| `cursor` | A GEMS rule in `.cursor/rules/` and agent definitions in `.cursor/agents/`. |
| `vscode` | Copilot instructions in `.github/copilot-instructions.md` and `.agent.md` definitions in `.github/agents/`. |
| `windsurf` | A GEMS rule in `.windsurf/rules/` that routes commands to the installed agent instructions. |
| `none` | Load `_gems/core/agents/gems-orchestrator.md` manually, then type `*init`. |

The Orchestrator dispatches tasks and records workflow decisions. Use native delegation when available. On manual integrations, explicitly hand off to the designated role before acting. The destination engine's implementation lead changes the destination and submits attempts; the Engine Specialist takes that work when the engine has no lead for the language. The Equivalence Verifier submits the verdict for the handed-off candidate.

### Reinstall or change settings

Run `gems reinstall` from the already installed destination, or run `gems install` there again. In an interactive terminal the installer offers to reinstall with saved settings, change the assistant or validation profile, or cancel. When updating from a new npm archive, use its absolute path.

~~~shell
npm exec --package="<absolute path to the updated archive>" -- gems reinstall
gems reinstall --yes --ide claude-code --profile audit
~~~

Reinstallation refreshes the distributed agents, workflows, and managed instructions while preserving migration history, output artifacts, customized IDE agent definitions, and project instructions outside the managed block. Files an earlier installation distributed under `_gems/` and this version no longer does are removed. The selected profile becomes the default for new migrations. Use `*status` to resume an existing migration. GEMS creates an engine-specific `.gitignore` when the destination lacks one. The Unreal rules ignore generated files such as `Intermediate/`, `DerivedDataCache/`, and `.slnx` while allowing source assets and prebuilt plugin binaries to be versioned.

## Run a migration with the agents

| Command | Role | What happens |
| --- | --- | --- |
| `*init` | Orchestrator | Confirm the source path, engine versions, and target platform. Record the destination executables and commands in `migration-environment.json` and run `gems env check`. |
| `*diagnose` | Source Analyst | Record the source revision, inventory, scenarios, and gaps in route coverage. |
| `*plan` | Migration Planner | Propose a versioned strategy, units, technical checks, and equivalence criteria. |
| `*review` | Orchestrator | Show the current plan in chat so the developer can review it at their pace. |
| `*approve` | Orchestrator | Record the developer's explicit approval of the plan previously displayed in chat. |
| `*implement` | Implementation lead | Register an attempt before editing. Apply the approved scope, run the planned checks, and record the candidate. |
| `*verify` | Equivalence Verifier | Evaluate the current candidate against the agreed criteria and record evidence. |
| `*handoff` | Orchestrator | Preview what the next role receives and identify blockers. |
| `*status` and `*resume` | Orchestrator | Read the recorded phase, blockers, and any open attempt. |

The Orchestrator starts each turn with `gems next`, which names the role, command, capability and CLI commands of the next action from the recorded state. Each agent is a set of procedures (capabilities) traced to the migration model, with inputs, numbered steps, a definition of done and rejection criteria. Engine knowledge (project formats, asset import, error catalogs) lives in `_gems/migration/knowledge/<engine>/` for each of the four engines, and route recipes in `_gems/migration/recipes/`, loaded only when a capability needs them. The agents read the workflow instructions from `_gems/migration/workflows/` and use templates from `_gems/migration/templates/`. The source project is a read-only reference. Operations that would write to the source use a separate working copy. An upgrade from an older Markdown setup starts with `*init` to confirm its details for the structured record.

After `*plan` or `*review`, the Orchestrator presents the strategy, units, checks, and criteria in a normal chat message. Reply with an explicit decision that names the revision, such as `I approve r1` in the configured language, after reading it. GEMS checks that the content still matches the SHA-256 shown during review before recording the approval. The transition to implementation is a separate action.

### Handoffs and review

| Transition | CLI checks | Review with the receiving role |
| --- | --- | --- |
| Diagnosis → planning | Required records, a passing check of the current environment record, valid source directory, reference scenarios for new diagnoses, and declared blockers. | Check whether the planner can reproduce the source scenarios and distinguish unknown behavior from supported behavior. |
| Planning → implementation | Accepted diagnosis, valid units and dependencies, a mandatory equivalence criterion, and approval of the exact plan content. | Check that the plan covers the reference scenarios and names who owns each engine-specific boundary. |
| Implementation → verification | Passing current attempts for every unit, matching files, and integrity of recorded technical evidence. | Check whether the verifier can identify the candidate and repeat the required procedures with the available evidence. |
| Verification → complete | Matching candidate and plan, a result for every criterion, and evidence for passing results. | Review the observations that support the reported equivalence and explain any unresolved divergence. |

The installed engine profiles carry migration checklists for source diagnosis, target planning, implementation, and verification. A specialist owns each deliverable. The Orchestrator can ask for a read-only engine consultation when the profile identifies a relevant uncertainty. Verification uses a separate reviewer when the assistant can delegate. The CLI checks recorded outcomes and evidence integrity. Reviewers assess the observed behavior.

GEMS installs the migration specialists for the destination engine. Unreal has a C++ lead, architect, systems specialist, Blueprint specialist, and coordinator. Godot and Unity each have a language lead, architect, scene or Prefab specialist, and coordinator. GameMaker has a GML lead, architect, room and object specialist, and coordinator. The active `engine_specialists` list in `_gems/_config/project-config.yaml` records when to use each role. Script work goes to the matching implementation lead. Consultations handle specific engine questions, and related work can reuse the same specialist session. [Engine routing guide](src/gems/modules/migration/templates/engine-specialists.md)

### Record formats

The CLI reads structured JSON for setup, diagnosis, plan approval, attempts, verification, and history. The schema checks fields and allowed values. Required decisions and evidence links belong in those records. Use Markdown for rationale, design trade-offs, scenario walkthroughs, and review notes. The handoff preview renders the live contract result as Markdown and can be saved with `gems handoff > handoff.md`. Saved previews are review material. `gems advance` rechecks the current records before changing phase.

### Validation profiles and reusable evidence

Choose the starting profile in the installer or with `gems install --yes --ide <assistant> --profile standard` or `--profile audit`. Confirm it in `*init` and carry it into the approved plan. Standard uses focused tests and representative evidence. Audit retains the raw evidence and adds the measurements specified in the plan. The profile governs the work requested from the agents. Both profiles use the same contract rules for approval and required criteria. Existing records without a profile remain valid.

New plans with the `separated-roles` policy designate a `playable_validation_unit` and a `final_validation_unit`. A short editor or development playthrough of one original stage unlocks later units once its evidence is recorded. The final unit depends on all units and runs one build followed by one executable test through `gems attempt run`. The plan references both with `"uses"`: the commands themselves live in `migration-environment.json`. The test can cover multiple approved scenarios on that candidate. When a saved diagnosis lacks an authored content inventory, replanning returns to diagnosis to record it.

Before the final build and test, the Orchestrator presents the commands for separate approval in chat. The approval binds the attempt ID, approved plan content, and candidate file hashes. A new attempt or changed inputs require a new review. Collect any display or audio observations planned for delivery during this validation.

### Incremental validation

Each level of validation has a known cost, so checks run where an error is cheapest to fix:

| Level | When | What runs | Approval |
| --- | --- | --- | --- |
| Environment | Setup and diagnosis | `gems env check`: executables, versions, preflight commands | None |
| Quick | After each set of edits, and automatically at `gems attempt finish` | `gems check quick`: static project checks plus the environment's `quick` commands, cached by file content | None |
| Smoke | First playable unit | The environment's `smoke` command through `gems attempt run`, up to `smoke_budget` runs per attempt (3 by default) | None |
| Build and test | Final unit | The environment's `build` and `test` commands through `gems attempt run` | Developer |

The static checks need no engine. They resolve the references the engine would load: `res://` paths in Godot scenes, resources, scripts and project settings; resource paths and project registration in GameMaker `.yy` and `.yyp` records (trailing commas included); `.meta` files and GUIDs in Unity; `.uproject` modules and `.generated.h` includes in Unreal; and JSON syntax. `gems attempt finish` refuses a unit with a failing quick check, and a smoke result counts only for the files it ran on.

### Environment record and failure routing

`migration-environment.json` lists the tool executables and the exact build, test and preflight commands for this machine. Use `_gems/migration/templates/environment.json` and the destination profile's `environment` guidance. `gems env check` locates every executable, checks tool versions, runs the preflight commands (for example a headless project import) and prints a short summary of each failure. The diagnosis cannot be handed off until the current record passes. Correcting a path or an interpreter changes only this record: run the check again and approve the validation again, and the plan stays approved. Windows `.cmd` and `.bat` commands run through the shell automatically.

Every failed build, test or preflight carries a `failure_class` (`environment`, `import`, `compile`, `test` or `unknown`), a signature and a summary of the log lines that matter. GEMS routes `environment` failures itself: the attempt closes with an `environment_block`, replanning is refused, and the next final attempt waits for a passing `gems env check`. Other failures follow the implementer's `autofix` or `replan` decision. The same failure signature after a correction, or three unsuccessful attempts at one unit, records a repair block; use `gems attempt allow-retry` after the developer authorizes another correction.

When a new revision is approved after `gems replan`, units whose definition did not change keep their passed attempts (`carried_units`); the others are implemented again. `max_replans` in the project configuration (2 by default) limits replanning until the developer explicitly decides to continue with `--override-budget`.

The Verifier reviews the recorded results for the candidate and flags gaps as inconclusive. The CLI requires a matching report submission before it accepts delivery. These checks govern the GEMS command and record paths. The assistant host controls filesystem and terminal access. For research reporting, see the [Prometheus implementation deviations](docs/prometheus-implementation-deviations.md).

Map source scripts to destination scripts or classes with equivalent responsibilities. Map engine-owned bindings and settings to the corresponding destination configuration. Derive acceptance criteria from reproducible behaviors in the approved source scope. A confirmed divergence outside the approved tolerance fails the criterion. Missing or unreliable evidence makes it inconclusive. [Route recipes](src/gems/modules/migration/recipes/) cover every ordered pair of the supported engines (12 routes); the installer copies the ones that end in the destination engine. Routes from Unreal explain how to read Blueprint logic and export assets stored in binary `.uasset` files, and routes into GameMaker record that a 3D source changes dimension.

Original assets, maps and animations are preserved by default, and GEMS checks it without the model:

1. `gems source scan` hashes every source file and writes `source-inventory.json` with the authored content (assets, maps, animations) and the files that reference each item. The diagnosis can omit `authored_content` to take every scanned item; anything out of scope goes to `excluded_content` with a reason, and a diagnosis that silently leaves an original out is refused.
2. `gems assets transfer` copies the open attempt's mapped originals into the destination, writes Unity `.meta` files with stable GUIDs and stages Unreal imports in `unreal-import.py` for the editor's Python commandlet. `adapt` mappings stay with the implementer.
3. `gems check content` writes `content-report.json`: new media that is neither an original nor in the install baseline, and whether each preserved original is referenced by a scene, resource, script or project record (Unreal assets are binary and report `unknown`). `gems attempt finish` refuses new media, and the handoff to verification refuses originals that are missing or unused. The handoff records the report as `content_report`, with the reuse rate `arr`.

Map each in-scope ID in the plan under `content_mappings`. Use `copy` for byte identity, `import` for native assets, or `adapt` for a format conversion that preserves authored data. Confirm that the game actually uses the mapped assets, map layout and animation frames. Substitutions and exclusions are listed in the review and require `--accept-content-exceptions` with the reviewed digest after the developer explicitly accepts them.

The steps above cover identity and binding for new migrations. Plans recorded before the content inventory, or criteria that cite asset identity directly, can use `gems evidence assets asset-map.json` with a mapping saved inside the migration output folder:

~~~json
[
  { "source": "assets/music.wav", "target": "Content/Audio/music.uasset", "mode": "import" },
  { "source": "assets/notice.txt", "target": "Content/notice.txt", "mode": "copy" }
]
~~~

`copy` confirms the expected paths and byte identity. `import` and `adapt` record both hashes and check presence at the destination path. Use the playable and final scenarios to compare the authored data, resource bindings and playback.

`gems evidence bundle packaged-smoke --scenario "Play, pause, retry and restart" --revision r1 --candidate CANDIDATE --file results/smoke.json` writes `evidence-runs/packaged-smoke.json`. Reference that manifest from each criterion it supports. GEMS verifies its plan, candidate and file hashes in the final verification. For Standard, keep the summarized results and the raw evidence the approved criteria cite. Store intermediate captures in a scratch directory and retain raw captures as planned in Audit. Bundling preserves the referenced files.

### Source engines GEMS does not know

The destination is always a supported engine; the source can be any engine. When GEMS has no adapter for the source engine named in setup, the Source Analyst first describes it in `source-description.json` (template in `_gems/migration/templates/`): the script extensions and their language (one GEMS reads, or a declaration pattern), globs for maps, animations and native assets, patterns for the references between files with the folder they resolve from (the project root, the referencing file's folder, or resource folders such as a Java classpath root), and the generated folders. A game written without an engine, such as Java with Swing, is described the same way. `gems source scan` uses that description, so the inventory, the use of each original and the symbol coverage stay as deterministic as for a supported engine. The diagnosis handoff is refused until the description exists, when it changed after the scan, or when a declared extension matches no file. A path built at run time, such as `"coin_" + frame + ".png"`, matches no pattern: the scan lists those originals as unused, for the Analyst to explain. When no recipe exists for the route, the planner writes `route-mapping.md` from its template and references it in the plan as `route_mapping` with its SHA-256: the plan review shows it, and approving the plan approves the mapping.

### Measure token usage

GEMS reads token usage from the local session logs of assistants that keep them; each assistant integration declares its reader. Codex and Claude Code have one, and both include their subagents: Codex subagents are separate sessions found by their parent thread, and Claude Code subagents are transcripts next to the session. In a migration chat of that assistant, GEMS associates the verified local session automatically when a phase advances or an implementation attempt starts. To start tracking during a phase, run `gems usage track` from that chat, or specify its ID with `gems usage track --thread <id>` from the destination terminal (add `--assistant <id>` when the project is configured for another assistant). Codex compresses archived sessions (`.jsonl.zst`): reading them needs Node.js 22.15 or newer, or the `zstd` command. The recorded project directory must match the destination. `gems usage report` reads the tracked local counters and shows `by_phase` and the cumulative `total` while the migration runs. A phase filter keeps the cumulative total. Each successful `gems advance` also includes the closed phase and cumulative counts in `usage` and saves a checkpoint in `<output-folder>/metrics/phase-*.json`.

Automatic counts are partial, based on recorded timestamps up to each GEMS transition. A closing response generated afterward can appear in the next phase. GEMS tracks the selected chat and its subagents and excludes other conversations. If manual imports exist for an automatically tracked thread, the report uses its manual records and flags the omission of automatic counts for that thread; its subagents are still counted automatically unless they were imported too. Saved phase checkpoints remain accessible in `metrics/` when local session logs are unavailable.

For a controlled `codex exec` run, pipe its output to the importer or give it a saved Codex JSONL file. `--source` names the stream type (`codex-exec` or `codex-session`); without it, GEMS takes the first type of the configured assistant.

~~~shell
codex exec --json "Run the assigned verification scenario" | gems usage import - --phase verification --revision r1 --model MODEL --effort EFFORT
gems usage report
~~~

For implementation, pass `--phase implementation --attempt ATTEMPT_ID`. GEMS resolves the unit and plan revision from the attempt record. Use `--duration MILLISECONDS` when wall time has been measured. Model and effort describe the actual Codex run and are supplied as labels. The importer reads the token counters the Codex CLI emits at the end of a turn. It stores numeric counters and attribution in one JSON record per import under `<output-folder>/metrics/`, without retaining the raw stream. [Codex machine-readable output](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable)

For an existing local session, provide a selected log and explicit bounds, for example `gems usage import SESSION.jsonl --source codex-session --phase verification --from 2026-11-29T17:14:00Z --to 2026-11-29T18:25:00Z`. For Claude Code, give the session transcript with `--source claude-session`: its subagents are read from the folder next to it, and each API response is counted once although the transcript repeats it per content block. Each sample is assigned by timestamp, from inclusive to exclusive. Retrospective totals are partial. For Codex, import each subagent session separately, and verify aggregation before comparing runs. `gems usage report` excludes overlapping retrospective imports for the same thread and identifies them. The report sums input and output tokens, with cache and reasoning as separate breakdowns. Missing counters stay unknown.

## Inspect and recover from the terminal

| Command | Purpose |
| --- | --- |
| `gems next` | Show the next action, the role and agent that own it, and the commands to run. |
| `gems status [--full]` | Show the phase, candidate, attempt IDs, environment and repair blocks, and contract blockers. `--full` prints the complete state with file fingerprints and evidence. |
| `gems env check` | Verify `migration-environment.json`: executables, tool versions and preflight commands. Exit status 1 means a failure. |
| `gems env show` | Show the environment record and whether its last check is current. |
| `gems source scan` | Inventory the source into `source-inventory.json`: file hashes, authored content and references. |
| `gems project register` | Register new resources where the destination engine keeps a project registry. GameMaker: new resources go into the `.yyp` and new event files into their object's `eventList`, copying an entry the project already has. |
| `gems assets transfer --actor <name>` | Copy the open attempt's mapped originals, write Unity `.meta` files and stage Unreal imports. |
| `gems check content` | Report new media and unused originals, and write `content-report.json`. Exit status 1 means a blocker. |
| `gems check coverage` | Report the source functions and events with a `src:` counterpart in the destination, and write `coverage-report.json`. |
| `gems check quick [files...]` | Run the static project checks and the quick commands for the open attempt's paths or the given files. Exit status 1 means an error. |
| `gems history [--phase <phase>]` | Read recorded events, optionally by phase. |
| `gems validate` | Check the current contract. Exit status 1 means the transition has blockers. |
| `gems handoff [--format json]` | Preview the current transition, receiving role, records, and blockers. Default output is Markdown. Exit status 1 means the handoff is blocked. |
| `gems advance --actor <name> [--phase <phase>]` | Apply the current contract and record the result. |
| `gems plan review [--format json]` | Show the plan and its review hash without changing migration state. Default output is Markdown. |
| `gems approve --revision <id> --digest <sha256> --actor <developer>` | Record approval for the reviewed plan content. An edit to the plan requires a new review and approval. |
| `gems attempt start --unit <id> --actor <name>` | Open an attempt and record the planned files before editing. |
| `gems attempt review-validation <id>` | Show the final build and test commands and approval hash. |
| `gems attempt approve-validation <id> --digest <sha256> --actor <name>` | Record the developer's approval of that attempt's final checks. |
| `gems attempt run <id> --check <id> --actor <name>` | Execute an approved build or test and record its result, failure class and log summary. Legacy plans with inline commands can use `--retry-launch` after resolving a denied launch. |
| `gems attempt allow-retry --reason <text> --actor <name>` | Record the developer's decision to continue after a repair block. |
| `gems attempt finish <id> --actor <name>` | Register the outcome from `attempts/<id>.json` in the output folder. |
| `gems verification submit --actor gems-equivalence-verifier` | Register the Verifier's report for the exact candidate. |
| `gems resume` | Find any open attempt and inspect changes to its planned files. |
| `gems attempt abandon <id> --reason <text> --actor <name>` | Close an incomplete attempt and preserve the files. If partial files changed, review them and then pass `--reconciled`. |
| `gems replan --reason <text> --actor <name> [--override-budget]` | Return to planning, or diagnosis if its inputs changed. Unchanged units keep their passed attempts once the new revision is approved. |

Run commands from the destination root. If `gems` is off PATH after installation through `npm exec`, use `node "<runtime.entry>" <command>` with the entry in `_gems/_config/project-config.yaml`. If that package location moved, rerun the installer with the archive to refresh it.

The delivery contract checks the plan and candidate identities, planned technical checks, and evidence files. Every agreed criterion gets a result. Mandatory criteria must pass, and each passing result must reference evidence in the output folder. The verifier evaluates what the gameplay observations show.

## Installed files

| Path | Contents |
| --- | --- |
| `_gems/_config/project-config.yaml` | Destination configuration and the CLI entry path. |
| `_gems/_config/manifest.yaml` | Installed GEMS version, modules, and distributed artifact paths. |
| `_gems/core/` and `_gems/migration/` | Agent definitions, compiled menus, workflows, templates, engine profiles, the route recipes into the destination engine, its knowledge pack, and the project format of every other engine for reading the source. |
| `_gems/_state/history/` | Recorded phase, approval, attempts, and history. |
| `_gems-output/` | Migration records, attempt reports, and evidence. |
| Integration files | Project instructions and agent registrations for the selected assistant. |

See the [packaging guide](docs/NPM-PUBLISH-GUIDE.md) for the release checks and the [changelog](CHANGELOG.md) for release history.
