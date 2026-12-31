# Unreal Engine 5 project format

Load this file when Unreal is the source or the destination. Confirm details against the engine version in the `.uproject` (`EngineAssociation`), recorded in setup.

## Layout

| Path | Content |
| --- | --- |
| `<Game>.uproject` | JSON: `EngineAssociation` (`"5.4"`), `Modules` (`Name`, `Type: "Runtime"`, `LoadingPhase: "Default"`), `Plugins` (`Name`, `Enabled`) |
| `Source/<Game>.Target.cs`, `Source/<Game>Editor.Target.cs` | Game and editor build targets |
| `Source/<Module>/` | `<Module>.Build.cs`, the module file with `IMPLEMENT_PRIMARY_GAME_MODULE`, and the classes, often split into `Public/` and `Private/` |
| `Config/` | `DefaultEngine.ini` (default map and game mode), `DefaultGame.ini` (project and packaging settings), `DefaultInput.ini` |
| `Content/` | Binary assets: `.uasset` and maps (`.umap`). `Content/Maps/Main.umap` is `/Game/Maps/Main` |
| `Binaries/`, `Intermediate/`, `Saved/`, `DerivedDataCache/` | Generated; never edit or version them |

The startup map and game mode live in `DefaultEngine.ini`:

```ini
[/Script/EngineSettings.GameMapsSettings]
GameDefaultMap=/Game/Maps/Main.Main
GlobalDefaultGameMode=/Script/MyGame.MyGameMode
```

## Modules

- Every module listed in the `.uproject` needs `Source/<Name>/<Name>.Build.cs`; `ge-ms check quick` checks it.
- A module you use from code goes in `Build.cs`: `PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "InputCore", "EnhancedInput" })`. Plugins such as Paper2D must also be enabled in the `.uproject` `Plugins` list.
- Classes used from other modules need the module's API macro: `class MYGAME_API AGrid : public AActor`.

## Reflection

The Unreal Header Tool reads `UCLASS()`, `USTRUCT()`, `UENUM()` and `GENERATED_BODY()` and writes `<File>.generated.h`, which must be the last include of the header.

```cpp
#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Pawn.h"
#include "Snake.generated.h"

UCLASS()
class MYGAME_API ASnake : public APawn
{
	GENERATED_BODY()
public:
	ASnake();
	virtual void Tick(float DeltaSeconds) override;

	UPROPERTY(EditDefaultsOnly, Category = "Snake")
	float StepSeconds = 1.f / 60.f;

protected:
	virtual void BeginPlay() override;
};
```

- Prefixes are required by the header tool: `A` for actors, `U` for other objects and components, `F` for structs, `E` for enums.
- `UPROPERTY` for values the editor, a Blueprint or the garbage collector must see: every pointer to a `UObject` member is `UPROPERTY() TObjectPtr<T>`. `UFUNCTION` for functions bound to dynamic delegates or called from Blueprints.

## Actors and the game framework

- Lifecycle: constructor (components with `CreateDefaultSubobject<T>(TEXT("Name"))` and `SetRootComponent`), `BeginPlay`, `Tick(DeltaSeconds)` when `PrimaryActorTick.bCanEverTick = true`, `EndPlay`, `Destroy()`.
- Framework: `AGameModeBase` (rules, default pawn), `APlayerController` (input), `APawn` or `ACharacter`, `AGameStateBase`, and `UGameInstance` or a `UGameInstanceSubsystem` for state that survives level changes.
- Timers: `GetWorldTimerManager().SetTimer(Handle, this, &ASnake::Step, StepSeconds, true)`. For logic that must run exactly once per source step, use a fixed-step accumulator in `Tick`.
- Input: Enhanced Input. `UInputAction` and `UInputMappingContext` are assets in `Content/`; add the context through `UEnhancedInputLocalPlayerSubsystem::AddMappingContext` and bind actions in `SetupPlayerInputComponent` with `UEnhancedInputComponent::BindAction`.

## Assets and maps

- `.uasset` and `.umap` are binary: never write them by hand. Create them in the editor or with editor Python (the `unreal` module, run by the `pythonscript` commandlet). `ge-ms assets transfer` writes `unreal-import.py` for originals mapped as `import`.
- Reference assets from C++ through a `UPROPERTY` set in a Blueprint subclass or the map, or with `ConstructorHelpers::FObjectFinder<UTexture2D>(TEXT("/Game/Art/Head.Head"))` in a constructor; use `TSoftObjectPtr` for assets loaded later.
- Placed actors live in the map. Maps created with World Partition store each actor in its own file under `__ExternalActors__`; for a small game, prefer a map without World Partition so the level stays one file.

## Build and test from the command line

- Editor target, needed before commandlets and smoke runs: `Engine/Build/BatchFiles/Build.bat <Game>Editor Win64 Development -Project=<abs path to .uproject>`.
- Package: `RunUAT.bat BuildCookRun -project=<abs path> -platform=Win64 -clientconfig=Shipping -build -cook -stage -pak -archive -archivedirectory=<dir>`.
- Tests (Automation): `UnrealEditor-Cmd.exe <project> -ExecCmds="Automation RunTests <filter>; Quit" -unattended -nullrhi -log`.
