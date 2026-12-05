# Changelog

## Unreleased

- Install the GEMS Orchestrator, four migration roles, and the selected engine's specialists in existing Unreal 5, Godot 4, and Unity 6 projects.
- Configure Codex, Claude Code, Cursor, VS Code with GitHub Copilot, or Windsurf. The installer also supports manual loading.
- Run diagnosis, planning, implementation, and verification with versioned approvals, attempt recovery, and evidence-based handoffs.
- Preview handoffs as Markdown or JSON, require a reference scenario for new diagnoses, and use engine-specific guidance for migration and focused consultations.
- Import Codex token usage by phase and implementation attempt. Add Standard and Audit validation profiles, reusable evidence runs, and the Godot-to-Unreal recipe.
- Reinstall from an npm archive while keeping migration history, output artifacts, existing agent definitions, and local project instructions.
- Generate an engine-specific `.gitignore` when the destination lacks one. The Unreal rules cover generated Visual Studio solutions and allow prebuilt plugin binaries to be versioned.
- Keep the CLI, engine extension guide, npm release instructions, and architecture records focused on the GEMS migration workflow.
- Keep build, test and preflight commands in `migration-environment.json`, verify them with `gems env check` before planning, and route environment failures without replanning. Plans reference those commands with `uses`.
- Classify failed checks (`environment`, `import`, `compile`, `test`, `unknown`) with a log summary, stop a failure that repeats after a correction, keep unchanged units after a replan, and bound replanning with `max_replans`. Run Windows `.cmd` and `.bat` commands through the shell. `gems status` is compact by default (`--full` for the complete state).
- Validate incrementally: `gems check quick` runs engine-independent static checks (Godot, GameMaker, Unity, Unreal) and cached quick commands, `gems attempt finish` refuses a unit that fails them, and the first playable unit can run a budgeted smoke check without developer approval.
- Preserve original content deterministically: `gems source scan` inventories the source and becomes the reference for authored content, `gems assets transfer` copies mapped originals (with Unity `.meta` files and an Unreal import script), and `gems check content` reports new media and unused originals. Unit finish refuses new media, the handoff to verification refuses missing or unused originals, and the content report (reuse rate and new media count) is recorded at the handoff.
- Restructure the agents as procedures: the five roles and the four implementation leads declare their role in the migration model and capabilities with inputs, steps, definition of done and rejection criteria. `gems next` tells the Orchestrator the next action. Add Godot 4 and GameMaker knowledge packs, a GameMaker to Godot 4 recipe, and `gems check coverage` for `src:` annotations.
- GameMaker: `gems check quick` reports event files missing from their object's `eventList`, `gems project register` registers resources and events by copying the project's own entries, and the knowledge pack gains an error catalog and a Godot 4 to GameMaker recipe. Engine profiles declare their support level, shown at installation.
- Move the Godot 4 to Unreal 5 recipe to `_gems/migration/recipes/godot-4-to-unreal-5.md` and align it, the Godot and Unreal profiles and the engine extension guide with the content and smoke-check flow. Content bindings report `unknown` for any engine whose project references GEMS cannot read, instead of `unbound`.
- Gather all engine-specific code in engine adapters (`src/gems/engine-profiles/<engine>/adapter.js`): detection, generated folders and `.gitignore`, content records, the reference graph, static checks, transfer steps, project registration and event files. The core no longer compares engine IDs, and `gems project register` works for any engine that keeps a project registry (GameMaker today).
