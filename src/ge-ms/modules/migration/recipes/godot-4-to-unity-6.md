# Godot 4 to Unity 6 recipe

Load this file when planning or implementing the Godot 4 → Unity 6 route, with `knowledge/godot-4/project-format.md` for the source and the destination files in `knowledge/unity-6/`. Annotate every ported method with its source: `// src: scripts/player.gd:_physics_process`.

## Structure

| Godot 4 | Unity 6 |
| --- | --- |
| Scene used as a level | Scene (`.unity`) listed in the build settings |
| Scene used as a reusable entity | Prefab |
| Node and its children | GameObject with components and child GameObjects |
| Script (`extends`, `class_name`) | `MonoBehaviour` (C# inheritance for script inheritance) |
| Custom `Resource` (`.tres`) | `ScriptableObject` asset |
| Autoload singleton | A singleton with `DontDestroyOnLoad`, or a static class |
| `@export` variables | `[SerializeField]` fields with the values set in the scene or Prefab |
| Signals | C# events or `UnityEvent` |
| Groups | Tags, or a registry list |
| `TileMapLayer` and `TileSet` | `Tilemap` under a `Grid` and `Tile` assets |
| `change_scene_to_file` | `SceneManager.LoadScene` |

## Lifecycle

| Godot 4 | Unity 6 |
| --- | --- |
| `_ready()` | `Awake` for own state, `Start` for references: Godot readies children before parents, Unity does not order `Awake` between objects |
| `_process(delta)` | `Update` with `Time.deltaTime` |
| `_physics_process(delta)` | `FixedUpdate` with `Time.fixedDeltaTime = 1f / physics_ticks_per_second` |
| `_input(event)`, `Input.is_action_*` | Input System actions, or `Keyboard.current` polling in `Update` |
| `Timer`, `await get_tree().create_timer(t).timeout` | `Invoke`, or a coroutine with `yield return new WaitForSeconds(t)` |
| `Area2D.body_entered` / `area_entered` | `OnTriggerEnter2D` |
| `CharacterBody2D.move_and_slide()` | `Rigidbody2D` (kinematic or dynamic) with `linearVelocity`, or `Physics2D.BoxCast` checks |
| `queue_free()`, `_exit_tree()` | `Destroy(gameObject)`, `OnDestroy` |
| `AnimatedSprite2D.animation_finished` | An Animation Event on the last frame |

## Coordinates and values

Godot 2D measures pixels with y growing down and angles growing clockwise; Unity measures world units with y growing up and angles growing counter-clockwise. Choose Pixels Per Unit once, record it in the plan and convert every position as `(x / ppu, -y / ppu)`. Godot 3D (y up, meters, right-handed) maps to Unity (y up, meters, left-handed) as `(x, y, -z)`.

| Godot 4 | Unity 6 |
| --- | --- |
| `position` | `transform.position = new Vector3(x / ppu, -y / ppu, 0)` |
| `rotation` (radians, clockwise) | `transform.rotation = Quaternion.Euler(0, 0, -rotation * Mathf.Rad2Deg)` |
| `scale` | `transform.localScale` |
| `z_index` | `SpriteRenderer.sortingOrder` |
| `Sprite2D.centered`, `offset` | Sprite pivot: centered → `(0.5 - offset.x / w, 0.5 + offset.y / h)`; not centered → `(-offset.x / w, 1 + offset.y / h)` |
| `velocity` (pixels per second) | `Rigidbody2D.linearVelocity = new Vector2(v.x, -v.y) / ppu` |
| `get_node()`, `$Child`, `@onready` | Serialized references or `GetComponent` / `transform.Find` in `Awake` |
| `randi_range(a, b)`, `randf_range(a, b)` | `Random.Range(a, b + 1)` (exclusive integer maximum), `Random.Range(a, b)` |
| `[a, b].pick_random()` | `options[Random.Range(0, options.Length)]` |
| `print` | `Debug.Log` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Textures | `copy` | `Assets/Sprites/`; `ge-ms assets transfer` writes the `.meta` |
| `SpriteFrames`, `AnimationPlayer` tracks | `adapt` | `AnimationClip` and Animator Controller at the same speed |
| Audio files | `copy` | `Assets/Audio/` |
| Level scenes | `adapt` | Scene with every node at its converted position |
| Tile sheets and `TileMapLayer` | `copy` the sheet, `adapt` the map | Sliced sprites, `Tile` assets and a `Tilemap` with the same cells (y flipped) |
| Fonts | `copy` | `Assets/Fonts/`, with a TextMeshPro Font Asset |

## Verification hints

- Drive the same input in both games and compare positions per physics tick, converted back to pixels.
- Compare the first level's node and GameObject counts and positions.
