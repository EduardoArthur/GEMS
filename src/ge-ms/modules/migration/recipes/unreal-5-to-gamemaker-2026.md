# Unreal 5 to GameMaker recipe

Load this file when planning or implementing the Unreal 5 → GameMaker route, with `knowledge/unreal-5/project-format.md` for the source and the destination files in `knowledge/gamemaker-2026/`. GameMaker is 2D: the route fits games built with Paper2D or a fixed orthographic camera. A 3D game has no direct counterpart, and the plan must record the change of dimension as a limitation. Annotate every ported event with its source: `// src: Source/Game/Private/Snake.cpp:ASnake::Tick`.

## Reading an Unreal source

- C++ in `Source/` is text and is read directly.
- Blueprint graphs, maps and assets are binary `.uasset` and `.umap` files. Read Blueprint logic in the editor (selected nodes copy as text) or ask the developer to export the graphs, and record where each behavior came from.
- Originals inside `.uasset` files cannot be copied byte for byte. Export them with the editor (Asset Actions → Export) or editor Python (`unreal.AssetExportTask`) to PNG or WAV, and map them as `adapt`, naming the export in the mapping. When the project keeps the original source files that were imported, map those as `copy` instead.

## Structure

| Unreal 5 | GameMaker |
| --- | --- |
| Level (`.umap`) | Room with an instance layer; orthographic camera width → view size |
| Actor class with sprite or flipbook components | Object with its sprite and event files |
| Actors placed in the level | Instances at the converted positions |
| C++ inheritance, Blueprint parent class | Parent object and `event_inherited()` |
| `GameMode`, `GameInstance`, subsystems | Persistent controller object, or `global.*` |
| `UPaperTileMap` | Tile layer with a tile set built from the exported sheet |
| `OpenLevel` | `room_goto(rm_<name>)` |

Create every resource by copying an existing record of the same type in the destination and editing it, then run `ge-ms project register`.

## Callbacks

| Unreal 5 | GameMaker event file |
| --- | --- |
| Constructor, `BeginPlay` | `Create_0.gml` |
| `Tick(DeltaSeconds)` | `Step_0.gml`; logic that adds a fixed amount per tick keeps it per step at the game speed, logic scaled by `DeltaSeconds` uses `delta_time / 1000000` |
| `EndPlay`, `Destroyed` | `Destroy_0.gml` or `CleanUp_0.gml` |
| `OnComponentBeginOverlap` | `Collision_<object>.gml`, or `place_meeting` checks in Step |
| `SetTimer(..., Seconds, ...)` | An alarm: `alarm[0] = round(Seconds * game_get_speed(gamespeed_fps))` and `Alarm_0.gml` |
| `UPaperFlipbookComponent::OnFinishedPlaying` | `Other_7.gml` (Animation End) |
| UMG widgets | `Draw_64.gml` (Draw GUI) |
| Enhanced Input actions | `keyboard_check` / `keyboard_check_pressed` / `keyboard_check_released` in Step |

## Values

Paper2D draws in the X–Z plane with Z up; GameMaker draws in pixels with y down. Record the scale `s` (pixels per Unreal unit; 1 by default) and the level point that becomes the room's top-left corner: `x = (X - X0) * s`, `y = (Z0 - Z) * s`.

| Unreal 5 | GameMaker |
| --- | --- |
| `GetActorLocation()` | `x`, `y` with the conversion above |
| Velocity (units per second) | `hspeed = Vx * s / game_speed`, `vspeed = -Vz * s / game_speed` (pixels per step) |
| `SetActorScale3D` | `image_xscale`, `image_yscale` from the X and Z scale |
| `TranslucencySortPriority`, Y (depth) | `depth` (lower draws in front) |
| `SpawnActor<T>` | `instance_create_layer(x, y, "Instances", obj)` |
| `Destroy()` | `instance_destroy()` |
| `FMath::RandRange(a, b)` (both ends included) | `irandom_range(a, b)` |
| `FMath::FRandRange(a, b)` | `random_range(a, b)` |
| `UGameplayStatics::PlaySound2D` | `audio_play_sound(snd, 0, false)` |
| `UE_LOG` | `show_debug_message` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Sprites and flipbooks | `adapt` (frames exported to PNG), or `copy` of the raw source files | One sprite per flipbook with one PNG per frame, at the same frames per second |
| Sounds | `adapt` (exported to WAV), or `copy` of the raw files | Sound resources |
| Tile maps | `adapt` | Tile set from the exported sheet and a tile layer with the same cells |
| Levels | `adapt` | Rooms with every actor at its converted position |

## Verification hints

- Drive the same input in both games and compare positions per step, converted with the recorded scale.
- `ge-ms check quick` must report no unregistered resources or event files before the final build.
