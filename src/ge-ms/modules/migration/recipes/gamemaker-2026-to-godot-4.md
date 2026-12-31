# GameMaker to Godot 4 recipe

Load this file when planning or implementing the GameMaker → Godot 4 route, with `knowledge/gamemaker-2026/project-format.md` for the source and the destination files in `knowledge/godot-4/`. Annotate every ported function or event with its source: `## src: objects/obj_snake/Step_0.gml`.

## Structure

| GameMaker | Godot 4 |
| --- | --- |
| Room | Scene (`.tscn`) with a `Node2D` root; room size → viewport size |
| Instance layer and placed instances | Child nodes at the same `x`, `y`, scale and rotation (see angles below) |
| Object | Scene (`PackedScene`) with a script; the sprite becomes `Sprite2D` or `AnimatedSprite2D` |
| Parent object | Script inheritance: `extends "res://scripts/parent.gd"` or a `class_name` |
| Persistent object, `global.*` | Autoload singleton |
| Tile layer | `TileMapLayer` with a `TileSet` built from the original tile sheet, same cell size |
| Room order, `room_goto` | `get_tree().change_scene_to_file("res://scenes/<room>.tscn")` |

## Events

| GameMaker event | Godot 4 |
| --- | --- |
| Create | `_ready()` |
| Step (Begin, Step, End) | `_physics_process(_delta)`; keep the order inside one function when Begin and End Step exist |
| Alarm n | A step counter decremented in `_physics_process`, or a one-shot `Timer` with `wait_time = steps / game_speed` |
| Draw | `_draw()` with `queue_redraw()` each step, or nodes that draw themselves |
| Draw GUI | Nodes under a `CanvasLayer` |
| Collision with object | `Area2D` signals (`area_entered`, `body_entered`) or overlap queries; on a grid game, a cell lookup is closer to the source |
| Key held / pressed / released | `Input.is_action_pressed` / `is_action_just_pressed` / `is_action_just_released` with actions bound to the same keys |
| Room Start | `_ready()` of the room scene's root |
| Destroy, Clean Up | Code before `queue_free()`, or `_exit_tree()` |
| Animation End | `AnimatedSprite2D.animation_finished` |
| User Event n | A method on the object's script |

## Timing

GameMaker runs logic once per step at the game speed. Set `physics/common/physics_ticks_per_second` to that speed and keep the per-step increments of the source in `_physics_process`, without multiplying by delta. The movement per step then matches the source exactly, which makes position comparisons in verification valid.

## Built-in variables and functions

| GameMaker | Godot 4 |
| --- | --- |
| `x`, `y` | `position.x`, `position.y` (both engines: origin top-left, y grows down) |
| `direction`, `speed` | `velocity = Vector2.from_angle(-deg_to_rad(direction)) * speed`: GameMaker angles grow counter-clockwise on screen, Godot angles clockwise |
| `hspeed`, `vspeed` | `velocity.x`, `velocity.y` |
| `image_angle` | `rotation = -deg_to_rad(image_angle)` |
| `image_xscale`, `image_yscale` | `scale` |
| `sprite_index`, `image_index`, `image_speed` | `AnimatedSprite2D.animation`, `frame`, `speed_scale` |
| Sprite origin (`xorigin`, `yorigin`) | `centered = false` and `offset = Vector2(-xorigin, -yorigin)` |
| `depth` | `z_index = -depth` (lower depth draws in front in GameMaker) |
| `instance_create_layer(x, y, layer, obj)` | `var node := Obj.instantiate()`; set `position`; `add_child(node)` |
| `instance_destroy()` | `queue_free()` |
| `room_restart()` | `get_tree().reload_current_scene()` |
| `random(n)`, `irandom(n)`, `irandom_range(a, b)` | `randf() * n`, `randi_range(0, n)`, `randi_range(a, b)` |
| `choose(a, b, c)` | `[a, b, c].pick_random()` |
| `audio_play_sound(snd, priority, loop)` | `AudioStreamPlayer` with the original stream; `play()`; loop only if the source loops |
| `draw_text`, `draw_sprite` | `Label` or `draw_string`; `Sprite2D` or `draw_texture` |
| `show_debug_message` | `print` |

## Content mappings

| Original | Mode | Destination |
| --- | --- | --- |
| Sprite frame PNGs | `copy` | `assets/sprites/<spr>/<file>.png`, unchanged |
| Sprite record (`.yy`) with more than one frame | `adapt` | `SpriteFrames` `.tres` with the same frames, speed (frames per second) and loop |
| Sounds | `copy` | `assets/sounds/<file>` |
| Rooms | `adapt` | `.tscn` with every instance at its original position and the room size |
| Tile sheets and tile layers | `copy` the sheet, `adapt` the layer | `TileSet` and `TileMapLayer` with the same cells |

## Verification hints

- Drive the same input sequence in both games and compare positions or grid cells per step.
- Compare the first room's instance count and positions with the room record.
- Use `ge-ms check content` to show that every original sprite and sound is referenced.
