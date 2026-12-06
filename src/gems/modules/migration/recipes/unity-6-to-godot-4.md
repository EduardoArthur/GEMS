# Unity 6 to Godot 4 recipe

Load this file when planning or implementing the Unity 6 → Godot 4 route, with `knowledge/unity-6/project-format.md` for the source and the destination files in `knowledge/godot-4/`. Port to GDScript, the language of the Godot lead; Godot's .NET build runs C# but needs its own editor and export templates, which the plan must record. Annotate every ported function with its source: `## src: Assets/Scripts/Player.cs:FixedUpdate`.

## Structure

| Unity 6 | Godot 4 |
| --- | --- |
| Scene (`.unity`) | Scene (`.tscn`) used as a level |
| Prefab | Scene used as a reusable entity (`PackedScene`) |
| GameObject with components | Node whose type covers the main component (`Sprite2D`, `CharacterBody2D`, `Area2D`, `Camera2D`), with child nodes for the others |
| `MonoBehaviour` | Script on the node; C# inheritance → `extends` or `class_name` |
| `ScriptableObject` asset | Custom `Resource` (`class_name` + `extends Resource`) saved as `.tres` |
| Singleton with `DontDestroyOnLoad`, static class | Autoload |
| `[SerializeField]` fields | `@export` variables, with the values set in the scene |
| C# events, `UnityEvent` | Signals |
| Tags | Groups; layers → collision layers and masks |
| `Tilemap` and `Tile` assets | `TileMapLayer` and `TileSet` |
| `SceneManager.LoadScene` | `get_tree().change_scene_to_file` |

## Lifecycle

| Unity 6 | Godot 4 |
| --- | --- |
| `Awake`, `Start` | `_ready()` (children are ready before their parent) |
| `Update` | `_process(delta)` |
| `FixedUpdate` | `_physics_process(delta)` with `physics_ticks_per_second = 1 / Time.fixedDeltaTime` |
| `LateUpdate` | `_process` on a node with a higher `process_priority`, or `call_deferred` |
| `OnEnable`, `OnDisable` | `_enter_tree()`, `_exit_tree()` |
| `OnDestroy` | `_exit_tree()`, or `NOTIFICATION_PREDELETE` in `_notification` |
| `OnTriggerEnter2D` | `Area2D.body_entered` / `area_entered` |
| `OnCollisionEnter2D` | `RigidBody2D.body_entered` with contact monitoring, or the collisions of `move_and_slide()` |
| Coroutines, `Invoke` | `await get_tree().create_timer(t).timeout`, or a `Timer` node |
| Input System actions, `Input.GetKey` | Input Map actions and `Input.is_action_pressed` / `is_action_just_pressed` |

## Coordinates and values

Unity measures world units with y growing up and angles growing counter-clockwise; Godot 2D measures pixels with y growing down and angles growing clockwise. Use the source's Pixels Per Unit, record it in the plan and convert every position as `Vector2(x * ppu, -y * ppu)`. Unity 3D (y up, left-handed) maps to Godot 3D (y up, right-handed) as `Vector3(x, y, -z)`.

| Unity 6 | Godot 4 |
| --- | --- |
| `transform.position` | `position = Vector2(x * ppu, -y * ppu)` |
| `transform.rotation` (z, degrees) | `rotation = -deg_to_rad(z)` |
| `transform.localScale` | `scale` |
| `SpriteRenderer.sortingOrder` | `z_index` (within -4096 to 4096) |
| Sprite pivot `(px, py)` | `centered = false`, `offset = Vector2(-px * w, -(1 - py) * h)` |
| `Rigidbody2D.linearVelocity` (units per second) | `velocity = Vector2(v.x, -v.y) * ppu` |
| `GetComponent<T>()` | A typed child reference (`@onready var body: Area2D = $Body`) |
| `Random.Range(a, b)` with integers | `randi_range(a, b - 1)`: Unity excludes the integer maximum |
| `Random.Range(a, b)` with floats, `Random.value` | `randf_range(a, b)`, `randf()` |
| `Debug.Log` | `print` |
| `Time.deltaTime` | The `delta` argument |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Textures (single sprites) | `copy` | `assets/sprites/<file>`; the `.meta` stays behind |
| Sliced sprite sheets | `copy` the sheet, `adapt` the slices | `AtlasTexture` regions or `SpriteFrames`; Unity slice rectangles start at the bottom-left, Godot regions at the top-left |
| `AnimationClip` and Animator | `adapt` | `SpriteFrames` or `AnimationPlayer` tracks at the same speed |
| Audio files | `copy` | `assets/sounds/<file>` |
| Scenes and Prefabs | `adapt` | `.tscn` files with every object at its converted position |
| `Tilemap` | `adapt` | `TileMapLayer` with the same cells (y flipped) |
| Fonts | `copy` | `FontFile` |

## Verification hints

- Drive the same input in both games and compare positions per physics tick, converted to pixels with the recorded Pixels Per Unit.
- Unity serializes field values in scenes and Prefabs: compare them with the `@export` values, not only with the C# initializers.
