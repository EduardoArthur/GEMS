# GameMaker to Unity 6 recipe

Load this file when planning or implementing the GameMaker → Unity 6 route, with `knowledge/gamemaker-2026/project-format.md` for the source and the destination files in `knowledge/unity-6/`. Annotate every ported method with its source: `// src: objects/obj_snake/Step_0.gml`.

## Structure

| GameMaker | Unity 6 |
| --- | --- |
| Room | Scene (`.unity`) listed in the build settings; room size → orthographic camera size |
| Object | Prefab with a `MonoBehaviour`; the sprite becomes a `SpriteRenderer` |
| Instance layer and placed instances | GameObjects at the converted positions (see coordinates below) |
| Parent object, `event_inherited()` | C# base class, `base.Method()` |
| Persistent object, `global.*` | A singleton with `DontDestroyOnLoad`, or a static class |
| Tile layer | `Tilemap` under a `Grid` whose cell size is the tile size divided by Pixels Per Unit |
| `room_goto`, room order | `SceneManager.LoadScene` with the scenes in `EditorBuildSettings.asset` |

## Events

| GameMaker event | Unity 6 |
| --- | --- |
| Create | `Awake` for own state, `Start` for references to other objects |
| Begin Step, Step, End Step | `FixedUpdate` with `Time.fixedDeltaTime = 1f / <game speed>`; keep the three parts in source order inside one method, or use Script Execution Order |
| Alarm n | A step counter decremented in `FixedUpdate`, or `Invoke(nameof(M), steps / gameSpeed)` |
| Draw | Renderers (`SpriteRenderer`, `LineRenderer`); immediate drawing has no direct counterpart |
| Draw GUI | uGUI `Canvas` with `Image` and `TextMeshProUGUI` |
| Collision with object | `OnTriggerEnter2D` on a `Collider2D` set as trigger (one side needs a `Rigidbody2D`, kinematic is enough); on a grid game, a cell lookup is closer to the source |
| Key held / pressed / released | Input System: `Keyboard.current.<key>.isPressed` / `wasPressedThisFrame` / `wasReleasedThisFrame`, read in `Update` and consumed in `FixedUpdate` so no press is missed |
| Room Start | `Start` of a scene controller, or `SceneManager.sceneLoaded` |
| Destroy, Clean Up | `OnDestroy` |
| Animation End | An Animation Event on the last frame |
| User Event n | A method |

## Coordinates and values

GameMaker measures pixels from the room's top-left corner with y growing down; Unity measures world units with y growing up. Choose Pixels Per Unit once (the tile or sprite size is a good value), record it in the plan and convert every position as `new Vector2(x / ppu, -y / ppu)`.

| GameMaker | Unity 6 |
| --- | --- |
| `x`, `y` | `transform.position = new Vector3(x / ppu, -y / ppu, 0)` |
| `direction`, `speed` (pixels per step) | `velocity = new Vector2(Mathf.Cos(d), Mathf.Sin(d)) * speed * gameSpeed / ppu` with `d = direction * Mathf.Deg2Rad`: both angles grow counter-clockwise on screen |
| `hspeed`, `vspeed` | `new Vector2(hspeed, -vspeed) * gameSpeed / ppu` per second |
| `image_angle` | `transform.rotation = Quaternion.Euler(0, 0, image_angle)` |
| `image_xscale`, `image_yscale` | `transform.localScale` |
| Sprite origin (`xorigin`, `yorigin`) | Sprite pivot `(xorigin / w, 1 - yorigin / h)`, alignment Custom |
| `depth` | `SpriteRenderer.sortingOrder = -depth` (lower depth draws in front in GameMaker) |
| `instance_create_layer(x, y, layer, obj)` | `Instantiate(prefab, position, Quaternion.identity)` |
| `instance_destroy()` | `Destroy(gameObject)` |
| `room_restart()` | `SceneManager.LoadScene(SceneManager.GetActiveScene().buildIndex)` |
| `irandom(n)`, `irandom_range(a, b)` | `Random.Range(0, n + 1)`, `Random.Range(a, b + 1)`: the integer maximum is exclusive in Unity |
| `random(n)`, `choose(a, b, c)` | `Random.Range(0f, n)`, `options[Random.Range(0, options.Length)]` |
| `audio_play_sound(snd, priority, loop)` | `AudioSource.PlayOneShot(clip)`, or a looping `AudioSource` when the source loops |
| `show_debug_message` | `Debug.Log` |

GML numbers are doubles. Keep `double` for values that accumulate and must match the source exactly, or compare them with the tolerance approved in the plan.

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Sprite frame PNGs | `copy` | `Assets/Sprites/<spr>/<file>.png`; `ge-ms assets transfer` writes the `.meta` |
| Sprite with more than one frame | `adapt` | `AnimationClip` keying `SpriteRenderer.m_Sprite` at the source speed, with an Animator Controller |
| Sounds | `copy` | `Assets/Audio/<file>` |
| Rooms | `adapt` | Scene with every instance at its converted position |
| Tile sheets and tile layers | `copy` the sheet, `adapt` the layer | Sliced sprites, `Tile` assets and a `Tilemap` with the same cells (y flipped) |

## Verification hints

- Drive the same input in both games and compare positions per step, converted back to pixels with the recorded Pixels Per Unit.
- Check `Time.fixedDeltaTime` against the source game speed before comparing timing.
- Use `ge-ms check content` to show that every original sprite and sound is referenced through its GUID.
