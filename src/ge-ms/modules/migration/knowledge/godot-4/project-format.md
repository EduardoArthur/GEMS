# Godot 4 project format

Load this file when you write scenes, resources or project settings by hand. Confirm details against the Godot version recorded in setup.

## project.godot

An INI-like file. Godot 4 writes `config_version=5`.

| Section | Keys used in migrations |
| --- | --- |
| `[application]` | `config/name="Game"`, `run/main_scene="res://scenes/main.tscn"` |
| `[autoload]` | `Score="*res://scripts/score.gd"`: the `*` instantiates the script as a global node named `Score` |
| `[display]` | `window/size/viewport_width=320`, `window/size/viewport_height=240`, `window/stretch/mode="canvas_items"` |
| `[physics]` | `common/physics_ticks_per_second=60`: set it to the source game speed to keep per-step logic exact |
| `[rendering]` | `textures/canvas_textures/default_texture_filter=0` selects Nearest, for pixel art |

Input actions are serialized as verbose `InputEvent` objects. Do not hand-write them. Either add them in the editor's Input Map, or register them at startup in an autoload:

```gdscript
func _ready() -> void:
	if not InputMap.has_action("move_left"):
		InputMap.add_action("move_left")
		var key := InputEventKey.new()
		key.physical_keycode = KEY_LEFT
		InputMap.action_add_event("move_left", key)
```

## Scenes (.tscn)

```text
[gd_scene load_steps=3 format=3]

[ext_resource type="Script" path="res://scripts/snake.gd" id="1_snake"]
[ext_resource type="Texture2D" path="res://assets/head.png" id="2_head"]

[sub_resource type="RectangleShape2D" id="RectangleShape2D_head"]
size = Vector2(16, 16)

[node name="Snake" type="Node2D"]
script = ExtResource("1_snake")

[node name="Head" type="Sprite2D" parent="."]
texture = ExtResource("2_head")
centered = false

[node name="Hitbox" type="Area2D" parent="Head"]

[node name="Shape" type="CollisionShape2D" parent="Head/Hitbox"]
shape = SubResource("RectangleShape2D_head")

[connection signal="area_entered" from="Head/Hitbox" to="." method="_on_hitbox_area_entered"]
```

- `format=3` marks Godot 4. `load_steps` is the resource count plus one; Godot corrects it on save. A `uid="uid://..."` header is optional: Godot assigns one when the scene is saved.
- The first `[node]` is the root and has no `parent`. Children use `parent="."` or a path below the root.
- IDs only need to be unique inside the file.
- Instance another scene with `[ext_resource type="PackedScene" path="res://scenes/food.tscn" id="3_food"]` and `[node name="Food" parent="." instance=ExtResource("3_food")]`.
- After writing a scene, run `ge-ms check quick`: it resolves every `res://` reference.

## Resources (.tres)

Animated sprites use a `SpriteFrames` resource:

```text
[gd_resource type="SpriteFrames" load_steps=3 format=3]

[ext_resource type="Texture2D" path="res://assets/sprites/spr_run/frame_0.png" id="1_f0"]
[ext_resource type="Texture2D" path="res://assets/sprites/spr_run/frame_1.png" id="2_f1"]

[resource]
animations = [{
"frames": [{"duration": 1.0, "texture": ExtResource("1_f0")}, {"duration": 1.0, "texture": ExtResource("2_f1")}],
"loop": true,
"name": &"run",
"speed": 10.0
}]
```

`speed` is in frames per second. An `AnimatedSprite2D` plays it through its `sprite_frames` property.

## Scripts (GDScript 2)

- `extends Node2D`, typed members (`var speed: float = 4.0`), `@export` for editor-tunable values, `@onready var head: Sprite2D = $Head`.
- Signals: `signal ate(points: int)`, `ate.emit(10)`, `area.area_entered.connect(_on_area_entered)`.
- `class_name` registers a global class. The registry is refreshed when the editor imports the project (`--headless --import`), so a new `class_name` may be unknown to a parser until then.
- Godot 4.4 and later may write a `.uid` file next to each script. Keep it with its script.
