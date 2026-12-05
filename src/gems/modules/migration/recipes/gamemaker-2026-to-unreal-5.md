# GameMaker to Unreal 5 recipe

Load this file when planning or implementing the GameMaker → Unreal 5 route, with `knowledge/gamemaker-2026/project-format.md` for the source and the destination files in `knowledge/unreal-5/`. Annotate every ported function with its source: `// src: objects/obj_snake/Step_0.gml`.

## Structure

GameMaker games are 2D: build them on the Paper2D plugin (enable it in the `.uproject` and add `Paper2D` to `Build.cs`) with an orthographic camera.

| GameMaker | Unreal 5 |
| --- | --- |
| Room | Level (`.umap`); room size → orthographic camera `OrthoWidth` |
| Object | Actor class (C++, or a Blueprint subclass that holds asset references) with a `UPaperFlipbookComponent` or `UPaperSpriteComponent` |
| Instance layer and placed instances | Actors placed in the level at the converted positions |
| Parent object, `event_inherited()` | C++ base class, `Super::Method()` |
| Persistent object, `global.*` | `UGameInstanceSubsystem` |
| Tile layer | `UPaperTileMap` with a `UPaperTileSet` built from the original sheet, same tile size |
| `room_goto`, room order | `UGameplayStatics::OpenLevel` |

## Events

| GameMaker event | Unreal 5 |
| --- | --- |
| Create | Constructor for components and defaults; `BeginPlay` for the rest |
| Begin Step, Step, End Step | `Tick` with a fixed-step accumulator at the game speed, or the project's fixed frame rate (Engine → General Settings → Use Fixed Frame Rate) set to the game speed; keep the three parts in source order |
| Alarm n | A step counter in the fixed step, or `GetWorldTimerManager().SetTimer(Handle, this, &AObj::Alarm0, Steps / GameSpeed, false)` |
| Draw | Sprite and flipbook components; immediate drawing has no direct counterpart |
| Draw GUI | UMG widget (`UImage`, `UTextBlock`) added to the viewport |
| Collision with object | `OnComponentBeginOverlap` on a collision component; on a grid game, a cell lookup is closer to the source |
| Key held / pressed / released | Enhanced Input actions (Triggered, Started, Completed) bound in `SetupPlayerInputComponent` |
| Room Start | `BeginPlay` of the GameMode or a level actor |
| Destroy, Clean Up | `EndPlay` |
| Animation End | `UPaperFlipbookComponent::OnFinishedPlaying` on a non-looping flipbook |
| User Event n | A `UFUNCTION` or a delegate |

## Coordinates and values

Paper2D draws in the X–Z plane: X to the right, Z up, Y as depth. With the default 1 pixel per unit, a pixel is a centimeter. Record the scale in the plan and convert every position as `FVector(x * s, 0, -y * s)`.

| GameMaker | Unreal 5 |
| --- | --- |
| `x`, `y` | `SetActorLocation(FVector(x * s, Depth, -y * s))` |
| `direction`, `speed` (pixels per step) | Velocity `FVector(FMath::Cos(d), 0, FMath::Sin(d)) * Speed * GameSpeed * s` per second, `d` in radians: Z up keeps the counter-clockwise sense |
| `image_angle` | A rotation in the X–Z plane (pitch); confirm the sign in the playable stage |
| `image_xscale`, `image_yscale` | `SetActorScale3D(FVector(xscale, 1, yscale))` |
| Sprite origin (`xorigin`, `yorigin`) | Sprite pivot mode Custom at the same pixel |
| `depth` | `TranslucencySortPriority` on the sprite component, or the Y (depth) coordinate |
| `instance_create_layer` | `GetWorld()->SpawnActor<AObj>(Class, Location, Rotation)` |
| `instance_destroy()` | `Destroy()` |
| `room_restart()` | `UGameplayStatics::OpenLevel(this, FName(*UGameplayStatics::GetCurrentLevelName(this)))` |
| `irandom_range(a, b)`, `random(n)` | `FMath::RandRange(a, b)` (both ends included), `FMath::FRandRange(0.f, n)` |
| `choose(a, b, c)` | `Options[FMath::RandRange(0, Options.Num() - 1)]` |
| `audio_play_sound(snd, priority, loop)` | `UGameplayStatics::PlaySound2D(this, Sound)`; a looping `USoundWave` in a `UAudioComponent` for music |
| `show_debug_message` | `UE_LOG(LogTemp, Log, TEXT("..."))` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Sprite frame PNGs | `import` | Textures under `Content/Sprites/<spr>/` through the generated import script |
| Sprite with more than one frame | `adapt` | `UPaperSprite` per frame and a `UPaperFlipbook` at the source speed |
| Sounds (WAV) | `import` | `USoundWave`; other formats are converted (`adapt`) and recorded |
| Rooms | `adapt` | Level with every instance at its converted position |
| Tile sheets and tile layers | `import` the sheet, `adapt` the layer | `UPaperTileSet` and `UPaperTileMap` with the same cells |

## Verification hints

- Drive the same input in both games and compare positions per step, converted back to pixels with the recorded scale.
- Imported assets report their binding as `unknown`: cover each sprite and sound in the playable and final scenarios.
