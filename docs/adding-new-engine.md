# Add an engine to GE-MS

Everything specific to an engine lives in its folder, `src/ge-ms/engine-profiles/<engine-id>/`: the profile (guidance and support level), the agents, and the adapter with the code that works without the engine. The core never compares engine IDs; it asks the adapter. Route recipes and knowledge packs add guidance that agents load only when a capability needs it.

## Define the profile

Add `src/ge-ms/engine-profiles/<engine-id>/engine-profile.yaml`. Use an ID that includes the supported major version, and follow `tools/validator/schema/engine-profile.schema.json` and the existing profiles.

| Field | Content |
| --- | --- |
| `engine`, `paradigms`, `capabilities` | Identity, scripting and scene paradigms, and the features migrations rely on. |
| `migration_specialists` | One `implement` lead and the `consult` roles, each with an `id`, an `action` and a `use_when` description. |
| `migration_guidance` | `source_diagnosis`, `target_planning`, `target_implementation`, `target_verification`, `consult_when`, and `environment`: the tool, preflight, build, test, quick and smoke commands for this engine, as the `migration-environment.json` template expects. |
| `support` | `level` (L1 to L4), `status` (`experimental`, `beta` or `validated`), `validated_versions` and `notes`. The installer prints it. Start at L1 and raise the level only with what the code below supports; L4 needs a migration corpus with published metrics. |

## Define the agents

Put each agent under `src/ge-ms/engine-profiles/<engine-id>/agents/<id>.agent.yaml`, with module `migration` and installed ID `_ge-ms/migration/agents/<id>.md`.

- **The implementation lead** follows the procedure format of the existing leads: `model` (role in the migration model and its capabilities), `reads` and `never_read`, and the capabilities `port-unit` and `deliver-candidate`, each with a goal, inputs, knowledge to load, numbered steps, `done_when`, `reject_if`, escalation and output. The steps use the GE-MS commands (`ge-ms attempt start`, `ge-ms assets transfer`, `ge-ms check quick`, `ge-ms attempt finish`) and annotate ported code with `src:` comments. `tests/integration/agents-sop.test.js` checks that every model capability and menu command has a procedure.
- **Consultation roles** answer bounded questions about an engine boundary and return a recommendation; they do not change the destination.

Workflow transitions stay with the Orchestrator and equivalence stays with the Verifier.

## Write the adapter

Add `src/ge-ms/engine-profiles/<engine-id>/adapter.js`, exporting by default an object with `id` (the folder name) and `name`. [engine-adapters.js](../src/ge-ms/engine-adapters.js) discovers every engine folder with an adapter, and the list of supported engines comes from it: nothing in the core changes. Every other field is optional, and an engine without a field gets the generic behavior:

| Field | What it does | Without it |
| --- | --- | --- |
| `detect({ rootFiles, exists })` | Recognizes a destination root for `ge-ms install` | Only `--engine <engine-id>` selects the engine |
| `generatedFolders`, `gitignore` | Globs from the project root for the caches skipped when walking a project of this engine (`Library`, `Plugins/**/Intermediate`); patterns for a new `.gitignore` | Nothing skipped; an engine-agnostic `.gitignore` |
| `contentKind(file, read)` | Engine records that are authored content: maps, animations, native assets (media is detected by extension) | Only media is content |
| `references(files, read)` | The project's reference graph, used by `ge-ms source scan` and the binding check | Bindings report `unknown` |
| `failureSignatures` | `[class, pattern]` pairs for the messages of the engine's editor, importer and build tools, matched before the generic ones within each class | Only generic messages (licenses, SDKs, compilers, assertions) are classified |
| `staticChecks(root, files, { skip })` | References the engine would fail to load, malformed records, unregistered resources | `ge-ms check quick` runs the JSON check and the environment's quick commands |
| `afterCopy({ target, mapping })` | An extra step after `ge-ms assets transfer` copies an original (Unity writes a `.meta`) | — |
| `prepareEnvironment({ projectRoot, environment, setup })` | Writes the project files the recorded commands need and a new project lacks, before `ge-ms env check` runs the preflights, without changing existing files (Godot adds the export presets its export commands name). Returns `{ files, summary }`; throws when it cannot tell what to write | The developer creates those files in the editor |
| `nativeImport` | `{ file, task, script }` that stages imports into a native format (Unreal's Python import) | Such an `import` is left to the implementer as `needs-adaptation` |
| `register(projectRoot)` | `ge-ms project register` for engines that keep a project registry (GameMaker's `.yyp` and `eventList`) | The command reports there is nothing to register |
| `eventScript(file)` | Marks script files that are event handlers, counted as one symbol by `ge-ms check coverage` | Symbols come from the language rules |

Scripting languages are shared between engines (C# serves Unity and Godot), so they have their own registry, [languages.js](../src/ge-ms/content/languages.js): extensions, headers and the declaration pattern used by `ge-ms source scan` and `ge-ms check coverage`. Add an entry when the new engine brings another language. `tests/unit/generic-core.test.js` fails if an engine or assistant name appears in the core code or in the prompts every migration loads.

An engine used only as a source does not need an adapter to be migrated: the Source Analyst describes it per migration in `source-description.json` (see the README), and GE-MS builds an adapter from that description. Write an adapter when the engine should be a destination, or when its sources are common enough to describe once for every migration.

## Add knowledge and recipes

- **Knowledge pack:** `src/ge-ms/modules/migration/knowledge/<engine-id>/`, with `project-format.md`, `import-and-assets.md` and `error-catalog.md` (signature → failure class → fix) as the Godot 4 pack does. The installer copies the folder; the leads and roles load the files their capability names.
- **Route recipe:** `src/ge-ms/modules/migration/recipes/<source-id>-to-<destination-id>.md`, with the structure, lifecycle and built-in mappings, the content mapping modes and the verification hints for that pair. Write one for each ordered pair with every supported engine, in both directions, and name the source's `project-format.md` and the destination's knowledge folder by path in the first paragraph; `tests/unit/engine-adapters.test.js` checks both. Base it on approved source behavior and the destination's supported capabilities.

## Verify the integration

```sh
npm run validate:schemas
npm test
npm run test:package
```

Cover profile loading, the adapter (detection, static checks and reference graph on small fixture projects), installed agent routes, and preservation of local project files on reinstall. `tests/unit/engine-adapters.test.js` checks that every supported engine has an adapter. Run a representative migration on the real engine versions before raising the support level or claiming runtime coverage for a route.
