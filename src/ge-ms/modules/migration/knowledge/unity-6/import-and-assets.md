# Unity 6 assets and import

Load this file when you move original content into a Unity destination.

## How a file becomes an asset

1. `ge-ms assets transfer` copies the original bytes under `Assets/` and writes `<file>.meta` with a stable GUID (`fileFormatVersion: 2` and `guid` only).
2. On the next editor start or batch run, Unity imports the file with the default importer settings, adds them to the `.meta` and keeps the GUID. The imported data goes to `Library/`.
3. Scenes and Prefabs reference the asset by GUID. Never reference `Library/`, and never delete or regenerate a `.meta` once something references the asset.

Change importer settings in the editor, with an `AssetPostprocessor`, or with an editor script that sets them through `TextureImporter` or `AudioImporter` and calls `SaveAndReimport()`. Hand edits of a `.meta` work, but each field must match the importer's serialized names.

## Images

- Texture type Sprite (2D and UI) for sprites; it is the default in 2D templates, not in 3D ones.
- Pixel art: Filter Mode Point, Compression None, and a Pixels Per Unit that maps source pixels to world units consistently, for example 16 for 16-pixel tiles. Record the conversion in the plan.
- Pivot: set the sprite pivot to the source origin. Unity measures the pivot from the bottom-left, normalized: a GameMaker origin `(ox, oy)` on a `w × h` sprite becomes `(ox / w, 1 - oy / h)` with alignment Custom.
- Sheets: Sprite Mode Multiple, sliced by grid in the Sprite Editor or by an editor script. Slice rectangles also start at the bottom-left of the texture.
- One PNG per frame (GameMaker): import each frame as a Single sprite and build an `AnimationClip` that keys `SpriteRenderer.m_Sprite`, with an Animator Controller, or switch sprites from a script. The frame rate comes from the source playback speed.

## Audio

- WAV, OGG, MP3 and AIFF import as `AudioClip`.
- One-shot effects: `audioSource.PlayOneShot(clip)`. Music: an `AudioSource` with `loop = true`. Match the source's looping and volume.
- Load Type: Decompress On Load for short effects, Streaming for long music.

## Fonts

TTF and OTF import as `Font`. The legacy `Text` component uses it directly; TextMeshPro needs a Font Asset generated from it (Font Asset Creator in the editor, or `TMP_FontAsset.CreateFontAsset` at runtime). For pixel fonts, use point filtering on the atlas.

## Tile maps

The 2D Tilemap package (`com.unity.2d.tilemap`): a `Grid` with the source cell size, and a child `Tilemap` with a `TilemapRenderer`. Each tile is a `Tile` asset that points to a sprite sliced from the original sheet. Fill the map from the source tile data with an editor script (`tilemap.SetTile(new Vector3Int(x, y, 0), tile)`), remembering that the y axis points up.

## Paths and loading

- References go through GUIDs, so renaming in the editor is safe; renaming on disk is safe only together with the `.meta`.
- `Resources.Load` needs the asset under a `Resources/` folder and puts everything in that folder into the build. Prefer serialized references; Addressables is a separate package.
- Data read at runtime as files (JSON, text) goes to `Assets/StreamingAssets/`, read through `Application.streamingAssetsPath`, or into a `TextAsset` referenced from a component.
