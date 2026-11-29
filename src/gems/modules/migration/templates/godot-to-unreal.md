# Godot 4 to Unreal 5 migration recipe

## Prepare the route

1. Record both engine versions, the installed Unreal editor/build locations, the destination `.uproject`, the target platform, and whether the source can be run in a read-only snapshot. Reuse the source test entry points when available. Resolve missing executables and export capabilities before approving the plan.
2. Split the inventory by behavior. Distinguish file copies, imported assets, deterministic game rules, editor wiring, and rendering or audio produced at runtime. Trace Godot `_draw()`, `queue_redraw()`, tweens, shaders, and audio buses to their events and state. For each behavior in scope, name the destination owner and a reproducible check.
3. Pilot one scenario before approving a timing tolerance. Step both engines through the same inputs and record a shared event marker and the observable output on one time reference. Use the measured uncertainty to decide whether the proposed method can assess that tolerance. A screenshot tests a state and cannot establish its onset. A dispatch trace locates a sound request and cannot establish when the sound was heard.

## Implement in batches

| Batch | Procedure | Stop condition |
| --- | --- | --- |
| Core rules | Translate the state model first. Reuse source cases and feeds such as seeds, fixed steps, and input sequences. Compare transitions and invariants in one scripted run. | The approved deterministic cases pass, or the first difference is captured for investigation. |
| Assets | Create an output-relative JSON file with `source`, `target`, and `mode` per asset. Use `copy` for bytes carried over unchanged and `import` for destination-native files. Run `gems evidence assets <mapping>` after copying or importing. | All mapped paths are present, copied hashes match, and one runtime check covers each materially different binding or import configuration. |
| Presentation and audio | Bind the migrated rules to input, scenes, UI, and playback. Run the smallest approved scenario that reaches the changed state or triggers the cue. For timing, retain synchronized observations of origin and destination at the tested event. | The intended states, cues, and measured tolerances pass, or the report identifies the precise divergence or missing measurement. |
| Delivery | Build, cook, and stage the final candidate once using the approved platform configuration. Record its identity. Run one packaged session that exercises the core loop and any required restart or persistence checks. | The exact package launches and all scenarios assigned to that run have observable results. |

## Handoff

Use `gems status --summary` to get the current candidate and attempt IDs. Capture one compact result per execution. Keep only the observations needed for the approved criteria in Standard and retain the requested raw files in Audit. Use `gems evidence bundle` to reference the same run from multiple criteria. Reuse the final candidate's evidence across verification criteria, with independent review and focused reruns for observed differences, missing measurements, or candidate changes.
