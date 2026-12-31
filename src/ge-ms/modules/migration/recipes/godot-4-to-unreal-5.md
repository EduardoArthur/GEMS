# Godot 4 to Unreal 5 recipe

Load this file when planning or implementing the Godot 4 → Unreal 5 route, with `knowledge/godot-4/project-format.md` for the source and the destination files in `knowledge/unreal-5/`. Annotate every ported function with its source: `// src: scripts/player.gd:_physics_process`.

## Prepare the route

1. Record both engine versions, the destination `.uproject` and the target platform in setup. Put the Unreal editor, `UnrealEditor-Cmd` and `RunUAT` locations and the preflight, smoke, build and test commands in `migration-environment.json`, and run `ge-ms env check` before planning.
2. Run `ge-ms source scan`. The inventory lists the scripts (`.gd`, C#), scenes (`.tscn`), resources (`.tres`) and media, and the files that reference each item.
3. Derive reference scenarios from the source behavior, with matched inputs and state. For criteria that measure timing, establish the precision of the observation method before approving a tolerance.

## Structure

| Godot 4 | Unreal 5 |
| --- | --- |
| Main scene and scene changes (`change_scene_to_file`) | Map (`.umap`) per scene; `UGameplayStatics::OpenLevel` |
| Scene with a script on its root | Actor class (C++ or Blueprint) placed in the map, or spawned from a class reference |
| Child nodes of a scene | Components of the actor (`USceneComponent`, `UStaticMeshComponent`, `UPaperSpriteComponent` for 2D) |
| Autoload singleton | `UGameInstanceSubsystem` or `UGameInstance` subclass |
| `PackedScene` instanced at runtime | `TSubclassOf<AActor>` and `SpawnActor` |
| Signals | Dynamic multicast delegates (`DECLARE_DYNAMIC_MULTICAST_DELEGATE`) bound in `BeginPlay` |
| Groups | Actor tags or an interface |
| Input map actions in `project.godot` | Enhanced Input actions and a mapping context with the same bindings |

## Lifecycle

| Godot 4 | Unreal 5 |
| --- | --- |
| `_ready()` | `BeginPlay()` |
| `_process(delta)` | `Tick(DeltaSeconds)` with `PrimaryActorTick.bCanEverTick = true` |
| `_physics_process(delta)` | `Tick` with a fixed-step accumulator, or physics substepping when the behavior depends on a fixed rate |
| `_input(event)`, `_unhandled_input(event)` | Enhanced Input bindings in `SetupPlayerInputComponent` |
| `queue_free()` | `Destroy()` |
| `Timer` node | `FTimerHandle` with `GetWorldTimerManager().SetTimer` |

Godot 2D uses pixels with y down; Unreal uses centimeters with z up. Record the unit conversion and the axis mapping once in the plan and apply it everywhere.

## Content mappings

| Source | Mode | Destination |
| --- | --- | --- |
| `.png`, `.jpg`, `.wav`, `.ogg`, fonts | `import` | `Content/...` through `ge-ms assets transfer`, which stages them in `unreal-import.py` for the editor's Python commandlet |
| Data files read at runtime (`.json`, `.txt`) | `copy` | `Content/...` or a non-asset directory added to packaging |
| `.tscn`, `.tres` | `adapt` | Maps, Blueprints or data assets rebuilt by the implementer from the source values |

The originals keep their bytes in the source; Unreal stores imported assets as `.uasset`, so `ge-ms check content` reports their binding as `unknown`. Cover the bindings and playback with the playable and final scenarios.

## Validation

| Step | Procedure | Stop condition |
| --- | --- | --- |
| Each set of edits | `ge-ms check quick` on the changed files: `.uproject` modules and `.generated.h` includes | No errors |
| First playable unit | The environment's `smoke` command (for example `UnrealEditor-Cmd` with the map and `-nullrhi`) through `ge-ms attempt run`; without one, one Play In Editor session recorded by the developer | The authored stage loads and a gameplay action matches the source |
| Final unit | One build, cook and stage of the candidate with the approved configuration, then the single approved test on that package | The build and test pass; the handoff names the package and each observed result |

## Handoff

Run `ge-ms check content` and `ge-ms check coverage` before finishing the final unit. Use `ge-ms evidence bundle` to reference one execution from several criteria. The Verifier reviews the final candidate's recorded evidence and flags differences and missing observations.
