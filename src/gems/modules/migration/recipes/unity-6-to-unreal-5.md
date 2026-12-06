# Unity 6 to Unreal 5 recipe

Load this file when planning or implementing the Unity 6 → Unreal 5 route, with `knowledge/unity-6/project-format.md` for the source and the destination files in `knowledge/unreal-5/`. Annotate every ported function with its source: `// src: Assets/Scripts/Player.cs:Update`.

## Structure

| Unity 6 | Unreal 5 |
| --- | --- |
| Scene | Level (`.umap`) |
| Prefab | Actor class (C++) with a Blueprint subclass that holds the asset references |
| GameObject with components | Actor with components (`UStaticMeshComponent`, `USkeletalMeshComponent`, `UBoxComponent`, `UPaperSpriteComponent` for 2D) |
| `MonoBehaviour` on a GameObject | Code in the Actor, or a `UActorComponent` when several actors share it |
| `ScriptableObject` asset | `UPrimaryDataAsset` subclass |
| Singleton with `DontDestroyOnLoad`, static class | `UGameInstanceSubsystem` |
| `[SerializeField]` fields | `UPROPERTY(EditAnywhere)` with the values set in the level or the Blueprint defaults |
| C# events, `UnityEvent` | Dynamic multicast delegates |
| Tags; layers | Actor tags; collision channels and profiles |
| `SceneManager.LoadScene` | `UGameplayStatics::OpenLevel` |

## Lifecycle

| Unity 6 | Unreal 5 |
| --- | --- |
| `Awake` | Constructor (components, defaults) and `PostInitializeComponents` |
| `Start` | `BeginPlay` |
| `Update` | `Tick(DeltaSeconds)` with `PrimaryActorTick.bCanEverTick = true` |
| `FixedUpdate` | A fixed-step accumulator in `Tick` at `1 / Time.fixedDeltaTime`, or physics substepping for physics-driven behavior |
| `LateUpdate` | Tick group `TG_PostUpdateWork` |
| `OnDestroy` | `EndPlay` |
| `OnTriggerEnter` | `OnComponentBeginOverlap` |
| `OnCollisionEnter` | `OnComponentHit` |
| Coroutines, `Invoke` | `GetWorldTimerManager().SetTimer` |
| Input System actions | Enhanced Input actions and a mapping context with the same bindings |

## Coordinates and values

Both engines are left-handed. Unity uses meters with y up; Unreal uses centimeters with z up: `Unreal (X, Y, Z) = 100 * Unity (z, x, y)`. Euler angles do not map one to one: convert rotations through the axes and confirm them in the playable stage. A 2D Unity game in the XY plane maps to Paper2D's X–Z plane: `FVector(x * s, 0, y * s)`.

| Unity 6 | Unreal 5 |
| --- | --- |
| `transform.position` | `SetActorLocation` with the axis mapping above |
| `transform.localScale` | `SetActorScale3D` with the same axis mapping, without the factor 100 |
| `Instantiate(prefab, pos, rot)` | `GetWorld()->SpawnActor<AType>(Class, Location, Rotation)` |
| `Destroy(gameObject)` | `Destroy()` |
| `GetComponent<T>()` | `FindComponentByClass<T>()`, or a `UPROPERTY` component created in the constructor |
| `Random.Range(a, b)` with integers | `FMath::RandRange(a, b - 1)`: Unity excludes the integer maximum, Unreal includes it |
| `Random.Range(a, b)` with floats | `FMath::FRandRange(a, b)` |
| `Time.deltaTime` | `DeltaSeconds` |
| `Debug.Log` | `UE_LOG(LogTemp, Log, TEXT("..."))` |
| `AudioSource.PlayOneShot` | `UGameplayStatics::PlaySound2D` or `PlaySoundAtLocation` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Textures, audio (WAV), fonts | `import` | Assets under `Content/` through the generated import script |
| Models (FBX) | `import` | Static or skeletal meshes, with the import scale recorded |
| Materials and shaders | `adapt` | Unreal materials rebuilt from the source properties and textures |
| Animator controllers | `adapt` | Animation Blueprints, or flipbooks for 2D |
| Scenes and Prefabs | `adapt` | Levels and Blueprint subclasses with the source values |

## Verification hints

- Compare positions per fixed step after the axis and unit conversion.
- Imported assets report their binding as `unknown`: cover each in the playable and final scenarios.
