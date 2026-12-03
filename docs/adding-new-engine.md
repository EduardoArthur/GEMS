# Add an engine to GEMS

An engine profile describes the features and migration guidance available for an engine. GEMS uses profiles to inspect the source and plan the destination. The installer registers native agents from the selected destination profile. A migration route may also provide a recipe for an engine pair when an existing workflow needs more specific guidance.

## Define the profile and roles

1. Add `src/gems/engine-profiles/<engine-id>/engine-profile.yaml`. Use an ID that includes the engine's supported major version. Follow `tools/validator/schema/engine-profile.schema.json` and the existing profiles for capability, diagnosis, planning, implementation, verification, and consultation guidance.
2. Define the profile's `migration_specialists`. Give each entry an `id`, an `action`, and a `use_when` description. Include one `implement` lead and add `consult` roles for engine-specific questions that merit a separate consultation.
3. Put each agent definition under `src/gems/engine-profiles/<engine-id>/agents/<id>.agent.yaml`. Set its module to `migration` and its installed ID to `_gems/migration/agents/<id>.md`. The YAML menu must route the catalog's action to an implementation. Describe the agent's inputs, responsibilities, and expected output in migration terms.

An engine lead ports source scripts, preserves authored content, records the first playable observation, and runs the approved build and test in the final unit. Consultation roles answer bounded questions about an engine boundary. Workflow transitions stay with the Orchestrator and equivalence stays with the Verifier.

## Register installation support

1. Register the engine in `supportedEngines` in [engine-profiles.js](../src/gems/engine-profiles.js), and give automatic detection an unambiguous marker in [gems-install.js](../src/cli/commands/gems-install.js). The CLI also supports explicit selection with `gems install --engine <engine-id>`.
2. Add appropriate generated-file patterns to the [ignore generator](../tools/installer/lib/gitignore-generator.js). Preserve existing project ignore files and allow source, settings, and migration evidence to be versioned.
3. If the route needs engine-pair guidance, put it in `src/gems/modules/migration/templates/` and reference it from the relevant workflows. Base scenarios on the approved source behavior and the destination's supported capabilities.

## Verify the integration

```sh
npm run validate:schemas
npm run test:all
npm run test:package
```

Cover profile loading, destination detection, installed agent routes, and preservation of local project files on reinstall. Test a representative migration on the real engine versions before claiming runtime coverage for a route.
