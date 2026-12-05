# Unreal 5 to Unity 6 recipe

Load this file when planning or implementing the Unreal 5 → Unity 6 route, with `knowledge/unreal-5/project-format.md` for the source and the destination files in `knowledge/unity-6/`. Annotate every ported method with its source: `// src: Source/Game/Private/Snake.cpp:ASnake::Tick`.

## Reading an Unreal source

- C++ in `Source/` is text and is read directly.
- Blueprint graphs, maps and assets are binary `.uasset` and `.umap` files. Read Blueprint logic in the editor (selected nodes copy as text) or ask the developer to export the graphs, and record where each behavior came from.
- Originals inside `.uasset` files cannot be copied byte for byte. Export them with the editor (Asset Actions → Export) or editor Python (`unreal.AssetExportTask`) to PNG, WAV or FBX, and map them as `adapt`, naming the export in the mapping. When the project keeps the original source files that were imported, map those as `copy` instead.

## Structure

| Unreal 5 | Unity 6 |
| --- | --- |
| Level (`.umap`) | Scene (`.unity`) listed in the build settings |
| Actor class (C++ or Blueprint) | Prefab with a `MonoBehaviour` |
| Components | Components on the GameObject, or child GameObjects |
| `UActorComponent` shared by several actors | A separate `MonoBehaviour` |
| `GameMode`, `GameInstance`, subsystems | Singletons with `DontDestroyOnLoad` |
| `UPrimaryDataAsset` | `ScriptableObject` asset |
| `UPROPERTY(EditAnywhere)` | `[SerializeField]` fields with the values set in the scene or Prefab |
| Delegates | C# events or `UnityEvent` |
| Actor tags; collision channels | Tags; layers and the collision matrix |
| `OpenLevel` | `SceneManager.LoadScene` |

## Lifecycle

| Unreal 5 | Unity 6 |
| --- | --- |
| Constructor, `PostInitializeComponents` | `Awake` |
| `BeginPlay` | `Start` |
| `Tick(DeltaSeconds)` | `Update`; `FixedUpdate` for fixed-step logic |
| Tick group `TG_PostUpdateWork` | `LateUpdate` |
| `EndPlay`, `Destroyed` | `OnDestroy` |
| `OnComponentBeginOverlap` | `OnTriggerEnter` / `OnTriggerEnter2D` |
| `OnComponentHit` | `OnCollisionEnter` / `OnCollisionEnter2D` |
| `SetTimer` | `Invoke`, or a coroutine with `WaitForSeconds` |
| Enhanced Input actions | Input System actions with the same bindings |

## Coordinates and values

Both engines are left-handed. Unreal uses centimeters with z up; Unity uses meters with y up: `Unity (x, y, z) = Unreal (Y, Z, X) / 100`. Euler angles do not map one to one: convert rotations through the axes and confirm them in the playable stage. A Paper2D game in the X–Z plane maps to Unity 2D as `new Vector2(X, Z) / s`.

| Unreal 5 | Unity 6 |
| --- | --- |
| `GetActorLocation()` | `transform.position` with the axis mapping above |
| `SetActorScale3D` | `transform.localScale` with the same axis mapping, without the factor 100 |
| `SpawnActor<T>(Class, Location, Rotation)` | `Instantiate(prefab, position, rotation)` |
| `Destroy()` | `Destroy(gameObject)` |
| `FMath::RandRange(a, b)` (both ends included) | `Random.Range(a, b + 1)`: Unity excludes the integer maximum |
| `FMath::FRandRange(a, b)` | `Random.Range(a, b)` |
| `UGameplayStatics::PlaySound2D` | `AudioSource.PlayOneShot(clip)` |
| `UE_LOG` | `Debug.Log` |
| `DeltaSeconds` | `Time.deltaTime` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Textures and sprites | `adapt` (exported), or `copy` of the raw source files | `Assets/Sprites/` with `.meta` files |
| Sounds | `adapt` (exported to WAV), or `copy` of the raw files | `Assets/Audio/` |
| Static and skeletal meshes | `adapt` (exported to FBX) | `Assets/Models/`, with the import scale recorded |
| Flipbooks | `adapt` | `AnimationClip` at the same frames per second |
| Levels | `adapt` | Scene with every actor at its converted position |
| Materials | `adapt` | Unity materials rebuilt from the source parameters |

## Verification hints

- Compare positions per fixed step after the axis and unit conversion.
- Name the export of every `adapt` mapping so the verifier can trace the destination file to the source asset.
