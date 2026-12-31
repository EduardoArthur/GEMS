# Godot 4 to GameMaker recipe

Load this file when planning or implementing the Godot 4 → GameMaker route, with `knowledge/godot-4/project-format.md` for the source and the destination files in `knowledge/gamemaker-2026/`. Annotate every ported function or event with its source: `// src: scripts/player.gd:_physics_process`.

## Structure

| Godot 4 | GameMaker |
| --- | --- |
| Scene (`.tscn`) used as a level | Room (`rooms/<rm>/<rm>.yy`) with an instance layer; viewport size → room size |
| Scene used as a reusable entity, with its script | Object (`objects/<obj>/<obj>.yy`) and its event files |
| Child nodes placed in a level scene | Instances in the room at the same position, scale and rotation (see angles below) |
| Script inheritance or `class_name` | Parent object (`parentObjectId`) and `event_inherited()` |
| Autoload singleton | Persistent controller object created in the first room, or `global.*` variables |
| `TileMapLayer` with a `TileSet` | Tile layer with a tile set built from the original tile sheet, same cell size |
| `change_scene_to_file` | `room_goto(rm_<name>)` |

Create every resource by copying an existing record of the same type in the destination and editing it, then run `ge-ms project register`: it adds the resource to the `.yyp` and each event file to its object's `eventList`.

## Callbacks

| Godot 4 | GameMaker event file |
| --- | --- |
| `_ready()` | `Create_0.gml` |
| `_physics_process(delta)` | `Step_0.gml`; set the game speed to `physics_ticks_per_second` and drop the multiplication by delta when the source moves a fixed amount per tick |
| `_process(delta)` | `Step_0.gml`, scaling by `delta_time / 1000000` only when the source depends on real time |
| `_draw()` | `Draw_0.gml` |
| Nodes under a `CanvasLayer` | `Draw_64.gml` (Draw GUI) |
| `Timer.timeout` | An alarm: `alarm[0] = round(wait_time * game_speed)` and `Alarm_0.gml` |
| `Area2D.area_entered` / `body_entered` | `Collision_<object>.gml`, or `place_meeting` checks in Step |
| `_input(event)` / `Input.is_action_just_pressed` | `keyboard_check_pressed(<key>)` in Step, or `KeyPress_<key>.gml` |
| `_exit_tree()` / before `queue_free()` | `Destroy_0.gml` or `CleanUp_0.gml` |
| `AnimatedSprite2D.animation_finished` | `Other_7.gml` (Animation End) |
| Custom signals | User events (`event_user(n)`, `Other_<10 + n>.gml`) or direct calls between instances |

## Values

| Godot 4 | GameMaker |
| --- | --- |
| `position.x`, `position.y` | `x`, `y` (both: origin top-left, y grows down) |
| `velocity` | `hspeed`, `vspeed`, or `direction = -rad_to_deg(velocity.angle())` with `speed = velocity.length()` |
| `rotation` (radians, clockwise on screen) | `image_angle = -rad_to_deg(rotation)` |
| `scale` | `image_xscale`, `image_yscale` |
| `z_index` | `depth = -z_index` |
| `Sprite2D.centered`, `offset` | Sprite origin (`xorigin`, `yorigin`): centered → half the size; offset → `-offset` |
| `SpriteFrames` speed (frames per second) | Sprite playback speed with `playbackSpeedType` 0 (frames per second) |
| `randi_range(a, b)`, `randf()` | `irandom_range(a, b)`, `random(1)` |
| `[a, b].pick_random()` | `choose(a, b)` |
| `AudioStreamPlayer.play()` | `audio_play_sound(snd_<name>, 0, loop)` |
| `print` | `show_debug_message` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Textures and sprite frames | `copy` the PNGs, `adapt` the `SpriteFrames` | Sprite resource whose frames use the original images |
| Audio files | `copy` | Sound resource (`sounds/<snd>/`) referencing the original file |
| Level scenes | `adapt` | Room with every instance at its original position |
| Tile sheets and tile maps | `copy` the sheet, `adapt` the map | Tile set and tile layer with the same cells |

## Verification hints

- Drive the same input in both games and compare positions per step; set the game speed to the source physics rate first.
- `ge-ms check quick` must report no unregistered resources or event files before the final build.
