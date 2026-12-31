# Godot 4 assets and import

Load this file when you move original content into a Godot destination.

## How a file becomes a resource

1. `ge-ms assets transfer` copies the original bytes under `res://`, for example `assets/`.
2. On the next editor start, or with `godot --headless --path . --import` (Godot 4.2 and later), Godot writes `<file>.import` next to the file and the imported data under `.godot/imported/`.
3. Scenes and scripts reference the original path (`res://assets/hero.png`), never the `.godot` cache.

Do not write `.import` files by hand and do not version `.godot/`. If a scene loads before the import ran, the reference fails with `Failed loading resource`.

## Images

- Pixel art: set `rendering/textures/canvas_textures/default_texture_filter=0` (Nearest) in `project.godot`, or the filter on the node or texture.
- One PNG per frame, as GameMaker ships sprites: build a `SpriteFrames` resource with one texture per frame (see project-format.md).
- One sheet with a grid: `Sprite2D` with `hframes`, `vframes` and `frame`, or `AtlasTexture` regions.
- Origin: `Sprite2D` is centered by default. To reproduce a top-left or custom source origin, set `centered = false` and `offset = Vector2(-origin_x, -origin_y)`.

## Audio

- WAV, OGG and MP3 import directly. Play them with `AudioStreamPlayer` (or `AudioStreamPlayer2D` for positional sound): `stream = preload("res://assets/eat.wav")`, then `play()`.
- Looping: `AudioStreamOggVorbis.loop` and `AudioStreamMP3.loop`; WAV uses `loop_mode`. Match the source: one-shot effects must not loop.

## Fonts

- TTF and OTF become `FontFile` resources; BMFont `.fnt` files are supported.
- Apply them through a `Theme` or the `theme_override_fonts/font` property of a `Label`.

## Paths

- `res://` paths are case-sensitive in exported builds, even when the editor on Windows tolerates a wrong case. Keep the case of the copied files.
- Keep the content mapping targets stable: the binding check matches the exact path a scene references.
