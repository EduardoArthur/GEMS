# Godot 4 to Unreal 5 migration recipe

## Prepare the route

1. Record both engine versions, the destination `.uproject`, the target platform, and whether the source can be observed in a read-only snapshot. Put the Unreal editor and `RunUAT` locations and the build and test commands in `migration-environment.json` and run `gems env check` before planning. Reuse existing source tests as reference material.
2. Map the relevant `.gd` or C# scripts to Unreal scripts or C++ classes with equivalent responsibilities. Map engine-owned settings and bindings from `project.godot`, scenes, and resources to the corresponding Unreal configuration. List portable files separately.
3. Derive reference scenarios from the mapped source behavior. Use matched inputs and state for comparison. For criteria that measure timing, establish the precision of the observation method before approving a tolerance.

## Implement in batches

| Batch | Procedure | Stop condition |
| --- | --- | --- |
| Scripts | Read the source implementation. Port its handlers, conditions, state updates, and outputs into the corresponding script or class. Adapt engine APIs at the integration points. | The mapped scripts preserve their responsibilities and are ready for the shared checks. |
| Engine configuration | Translate the properties, defaults, and bindings actually used in the source. For configured input actions, match their defined bindings to the destination input configuration and connect them to the ported handler. | Destination configuration corresponds to the source entries approved for migration. |
| Assets | Copy portable files directly as bytes. If Unreal requires a native asset, preserve the original and use its supported importer. Record `source`, `target`, and `mode` (`copy` or `import`) in one mapping and run `gems evidence assets <mapping>`. | All expected files are at their mapped paths and the hashes match for direct copies. Imported asset bindings and playback are covered by the final gameplay scenarios where applicable. |
| First playable observation | Use Play In Editor once with the smallest original stage, actual map, placed actors, textures and animations. | The recorded observation compares the authored stage and a gameplay action before expanding the migration. |
| Final validation | After the edits to every prerequisite unit, build, cook, and stage the candidate using the approved configuration. Run the single approved test on that package and share the session when scenarios use the same state. | The build and test pass. The handoff identifies the exact package, each observed result, and the differences or missing evidence that the verifier must assess. |

## Handoff

Use `gems status` to get the current candidate and attempt IDs. Capture one compact result per execution. Keep only the observations needed for the approved criteria in Standard and retain the requested raw files in Audit. Use `gems evidence bundle` to reference the same run from multiple criteria. The independent Verifier reviews the final candidate's recorded evidence and flags differences and missing observations.
