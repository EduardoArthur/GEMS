# Route mapping: <source engine> to <destination engine>

Write this file in the output folder when no recipe exists for the route (`_ge-ms/migration/recipes/<source>-to-<destination>.md`). It plays the recipe's role for this migration: reference it from the plan with `route_mapping` (`file` and `sha256`), so the developer approves it with the plan. Fill every table from the source files and the destination knowledge; mark what you could not confirm.

## Structure

| Source | Destination | Evidence in the source |
| --- | --- | --- |
| Level or scene format | | |
| Reusable entity (object, prefab, actor) | | |
| Script attached to an entity | | |
| Global state and singletons | | |
| Tile maps | | |
| Scene changes | | |

## Lifecycle

| Source callback or event | Destination counterpart | Order and timing notes |
| --- | --- | --- |
| Creation | | |
| Per-frame or per-step update | | |
| Fixed-rate update | | |
| Timers | | |
| Collisions and overlaps | | |
| Input | | |
| Destruction | | |
| Animation end | | |

## Coordinates and values

Record the source and destination units, axis directions, angle direction and origin, and the conversion of a position, a velocity and a rotation. Name the step rate the source logic assumes.

| Source | Destination |
| --- | --- |
| Position | |
| Velocity | |
| Rotation | |
| Draw order | |
| Random integers (inclusive or exclusive maximum) | |

## Content mappings

| Original | Mode (`copy`, `import`, `adapt`) | Destination | Notes (exports, conversions) |
| --- | --- | --- | --- |

## Verification hints

- How to drive the same input in both games and compare state per step.
- What the developer must observe in the playable stage that the checks cannot.
