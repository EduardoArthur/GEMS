# Unreal 5 to Godot 4 recipe

Load this file when planning or implementing the Unreal 5 → Godot 4 route, with `knowledge/unreal-5/project-format.md` for the source and the destination files in `knowledge/godot-4/`. Annotate every ported function with its source: `## src: Source/Game/Private/Snake.cpp:ASnake::Tick`.

## Reading an Unreal source

- C++ in `Source/` is text and is read directly.
- Blueprint graphs, maps and assets are binary `.uasset` and `.umap` files. Read Blueprint logic in the editor (selected nodes copy as text) or ask the developer to export the graphs, and record where each behavior came from.
- Originals inside `.uasset` files cannot be copied byte for byte. Export them with the editor (Asset Actions → Export) or editor Python (`unreal.AssetExportTask`) to PNG, WAV or FBX, and map them as `adapt`, naming the export in the mapping. When the project keeps the original source files that were imported (for example in a `RawContent` folder), map those as `copy` instead.

## Structure

| Unreal 5 | Godot 4 |
| --- | --- |
| Level (`.umap`) | Scene (`.tscn`) used as a level |
| Actor class (C++ or Blueprint) | Scene used as a reusable entity, with a script |
| Components | Child nodes (`MeshInstance3D`, `CollisionShape3D`, `Sprite2D`, `AnimatedSprite2D`) |
| `GameMode`, `GameInstance`, subsystems | Autoloads |
| `UPrimaryDataAsset` | Custom `Resource` (`.tres`) |
| `UPROPERTY(EditAnywhere)` | `@export` variables, with the values set in the scene |
| Delegates | Signals |
| Actor tags; collision channels | Groups; collision layers and masks |
| `UPaperTileMap` | `TileMapLayer` and `TileSet` |
| `OpenLevel` | `get_tree().change_scene_to_file` |

## Lifecycle

| Unreal 5 | Godot 4 |
| --- | --- |
| Constructor (components, defaults) | Scene composition and `@export` defaults |
| `BeginPlay` | `_ready()` |
| `Tick(DeltaSeconds)` | `_process(delta)`; `_physics_process(delta)` for fixed-step logic |
| `EndPlay`, `Destroyed` | `_exit_tree()` |
| `Destroy()` | `queue_free()` |
| `OnComponentBeginOverlap` | `Area2D` / `Area3D` `body_entered` and `area_entered` |
| `OnComponentHit` | Collisions from `move_and_slide()`, or `RigidBody` `body_entered` with contact monitoring |
| `SetTimer` | `Timer`, or `await get_tree().create_timer(t).timeout` |
| Enhanced Input actions | Input Map actions with the same bindings |
| `UPaperFlipbookComponent::OnFinishedPlaying` | `AnimatedSprite2D.animation_finished` |

## Coordinates and values

Unreal is left-handed with centimeters, X forward, Y right and Z up; Godot 3D is right-handed with meters, X right, Y up and -Z forward: `Godot (x, y, z) = Unreal (Y, Z, -X) / 100`. A Paper2D game draws in the X–Z plane: Godot 2D uses `Vector2(X / s, -Z / s)` in pixels, with the scale `s` recorded in the plan. Confirm rotations in the playable stage after the axis change.

| Unreal 5 | Godot 4 |
| --- | --- |
| `GetActorLocation()` | `position` with the axis mapping above |
| `SpawnActor<T>(Class, Location, Rotation)` | `var node := Scene.instantiate()`; set `position`; `add_child(node)` |
| `FMath::RandRange(a, b)` (both ends included) | `randi_range(a, b)` |
| `FMath::FRandRange(a, b)` | `randf_range(a, b)` |
| `UGameplayStatics::PlaySound2D` | `AudioStreamPlayer.play()` with the exported sound |
| `UE_LOG` | `print` |
| `DeltaSeconds` | `delta` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Textures and sprites | `adapt` (exported), or `copy` of the raw source files | `assets/sprites/` |
| Sounds | `adapt` (exported to WAV), or `copy` of the raw files | `assets/sounds/` |
| Static and skeletal meshes | `adapt` (exported to FBX or glTF) | Imported scenes under `assets/models/` |
| Flipbooks | `adapt` | `SpriteFrames` at the same frames per second |
| Levels | `adapt` | `.tscn` with every actor at its converted position |
| Materials | `adapt` | `StandardMaterial3D` or shaders rebuilt from the source parameters |

## Verification hints

- Compare positions per fixed step after the axis and unit conversion.
- Name the export of every `adapt` mapping so the verifier can trace the destination file to the source asset.
