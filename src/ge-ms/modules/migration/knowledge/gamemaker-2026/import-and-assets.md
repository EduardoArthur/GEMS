# GameMaker assets and import

Load this file when you move original content into a GameMaker destination. Field names change between IDE versions: copy a record of the same type from the destination and edit it rather than writing one from memory.

## How a file becomes a resource

GameMaker has no import cache. A resource is a record (`<folder>/<name>/<name>.yy`) plus its files in the same folder, registered in the `.yyp`. A PNG or WAV dropped into the project folder is not a resource.

1. `ge-ms assets transfer` copies the original bytes to the mapped target, inside the resource folder: `sprites/spr_head/<frame>.png`, `sounds/snd_eat/snd_eat.wav`.
2. Create the record by copying an existing record of the same type and editing its name, file names, frame list and size.
3. Run `ge-ms project register` to add the record to the `.yyp`, then `ge-ms check quick`, which reports unregistered resources and missing paths.

## Sprites

- Each frame is one PNG in the sprite folder, named after the frame ID listed in `frames`; layer images live under `layers/<frame>/`. When you edit a copied record, keep the frame IDs consistent across `frames`, the `layers/` images and the keyframes of the sprite's embedded sequence.
- A sheet or atlas from the source becomes one sprite per animation with one PNG per frame. Cutting frames out of a sheet is an `adapt` mapping: record the cell size and order you used.
- Origin: `xorigin` and `yorigin` in pixels from the top-left. A source sprite centered by default (Godot `Sprite2D`) has its origin at half its width and height.
- Speed: the embedded sequence's `playbackSpeed` with `playbackSpeedType` 0 (frames per second) or 1 (frames per game frame). `image_speed` in code multiplies it.
- Collision masks: copy a record that already uses the mask shape you need (precise, rectangle, ellipse) and adjust the bounding box.
- Pixel art: turn off pixel interpolation in the target platform's Game Options (`options/<platform>/`), or the art blurs when scaled.

## Tile sets

`tilesets/<ts>/<ts>.yy` points to a sprite that holds the original sheet (`spriteId`) and declares the tile size, offset and separation. Keep the sheet bytes unchanged and match the source cell size. Room tile layers store tile indices, serialized (compressed in recent IDE versions): build rooms in the IDE, or edit a room record written by the same IDE version.

## Audio

- `sounds/<snd>/<snd>.yy` names its file (`soundFile`) and sets the compression or streaming type, volume and bit rate. WAV and OGG keep their bytes; check the pinned IDE before mapping MP3 as `copy`.
- Looping is not a property of the sound: it is the third argument of `audio_play_sound(snd, priority, loop)`. Match the source: music loops, one-shot effects do not.

## Fonts

A font resource is rendered from a typeface installed on the build machine into a glyph page when the project builds. To keep an original TTF or OTF exact, add it as an Included File and load it at runtime with `font_add`, or install it on the build machine and record that in `migration-environment.json`.

## Included files

Data the game reads at runtime (JSON, text, original fonts) goes to `datafiles/` and into the `.yyp` list of included files. Read it with `file_text_open_read`, `json_parse` or `buffer_load`.

## Names

Resource names are GML identifiers (letters, digits and underscores, not starting with a digit) and must be unique across all resource types. Keep the source names when they are valid; otherwise rename and record the new name as the mapping target.
