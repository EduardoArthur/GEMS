# Unity 6 to GameMaker recipe

Load this file when planning or implementing the Unity 6 → GameMaker route, with `knowledge/unity-6/project-format.md` for the source and the destination files in `knowledge/gamemaker-2026/`. GameMaker is 2D: a Unity game that depends on 3D cameras or physics has no direct counterpart, and the plan must record the change as a limitation. Annotate every ported event with its source: `// src: Assets/Scripts/Player.cs:FixedUpdate`.

## Structure

| Unity 6 | GameMaker |
| --- | --- |
| Scene | Room with an instance layer; camera size → room or view size |
| Prefab with a `MonoBehaviour` | Object (`objects/<obj>/<obj>.yy`) and its event files |
| GameObjects placed in a scene | Instances at the converted positions |
| C# inheritance | Parent object and `event_inherited()` |
| Singleton with `DontDestroyOnLoad`, static class | Persistent controller object, or `global.*` |
| `ScriptableObject` data | A struct built in a script, or a JSON Included File read with `json_parse` |
| `Tilemap` | Tile layer with a tile set built from the original sheet |
| `SceneManager.LoadScene` | `room_goto(rm_<name>)` |

Create every resource by copying an existing record of the same type in the destination and editing it, then run `ge-ms project register`.

## Callbacks

| Unity 6 | GameMaker event file |
| --- | --- |
| `Awake`, `Start` | `Create_0.gml` |
| `FixedUpdate` | `Step_0.gml`; set the game speed to `1 / Time.fixedDeltaTime` |
| `Update` | `Step_0.gml`, scaling by `delta_time / 1000000` only when the source depends on real time |
| `LateUpdate` | `Step_2.gml` (End Step) |
| `OnDestroy` | `Destroy_0.gml` or `CleanUp_0.gml` |
| `OnTriggerEnter2D`, `OnCollisionEnter2D` | `Collision_<object>.gml`, or `place_meeting` checks in Step |
| `Invoke`, coroutines with `WaitForSeconds(t)` | An alarm: `alarm[0] = round(t * game_get_speed(gamespeed_fps))` and `Alarm_0.gml` |
| uGUI `Canvas` | `Draw_64.gml` (Draw GUI) |
| Animation Events | `Other_7.gml` (Animation End) or `image_index` checks |
| Input System actions | `keyboard_check` / `keyboard_check_pressed` / `keyboard_check_released` in Step |

## Values

Use the source's Pixels Per Unit, record it in the plan and convert positions with the room's top-left corner at world `(0, 0)`: `x = pos.x * ppu`, `y = -pos.y * ppu`.

| Unity 6 | GameMaker |
| --- | --- |
| `transform.position` | `x = pos.x * ppu`, `y = -pos.y * ppu` |
| `transform.rotation` (z, degrees) | `image_angle = z`: both grow counter-clockwise on screen |
| `transform.localScale` | `image_xscale`, `image_yscale` |
| `SpriteRenderer.sortingOrder` | `depth = -sortingOrder` |
| Sprite pivot `(px, py)` | Sprite origin `xorigin = px * w`, `yorigin = (1 - py) * h` |
| `Rigidbody2D.linearVelocity` (units per second) | `hspeed = v.x * ppu / game_speed`, `vspeed = -v.y * ppu / game_speed` (pixels per step) |
| `Instantiate(prefab, pos, rot)` | `instance_create_layer(x, y, "Instances", obj)` |
| `Destroy(gameObject)` | `instance_destroy()` |
| `Random.Range(a, b)` with integers | `irandom_range(a, b - 1)`: Unity excludes the integer maximum |
| `Random.Range(a, b)` with floats, `Random.value` | `random_range(a, b)`, `random(1)` |
| `AudioSource.PlayOneShot`, looping `AudioSource` | `audio_play_sound(snd, 0, false)`, `audio_play_sound(snd, 0, true)` |
| `Debug.Log` | `show_debug_message` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Textures (single sprites) | `copy` | Sprite resource whose frame is the original image |
| Sliced sprite sheets, `AnimationClip` | `adapt` | One sprite per animation with one PNG per frame, cut from the sheet at the recorded rectangles, at the source speed |
| Audio files | `copy` | Sound resource referencing the original file |
| Scenes and Prefabs | `adapt` | Rooms and objects with every instance at its converted position |
| `Tilemap` | `copy` the sheet, `adapt` the map | Tile set and tile layer with the same cells (y flipped) |
| Fonts | `copy` | Included File loaded with `font_add` |

## Verification hints

- Drive the same input in both games and compare positions per step, converted to world units.
- `ge-ms check quick` must report no unregistered resources or event files before the final build.
