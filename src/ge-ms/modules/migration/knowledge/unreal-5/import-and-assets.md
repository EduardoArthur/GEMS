# Unreal Engine 5 assets and import

Load this file when you move original content into an Unreal destination.

## How a file becomes an asset

Unreal does not load PNG, WAV or TTF files from `Content/`: each original must be imported into a `.uasset`.

1. For each mapping with mode `import`, `ge-ms assets transfer` stages the original under `<output folder>/import-staging/` and writes `unreal-import.py`, with one `AssetImportTask` per file (destination package under `/Game/...` and asset name).
2. Run it once through the environment: `UnrealEditor-Cmd.exe <project.uproject> -run=pythonscript -script=<path to unreal-import.py>`. It needs the Python Editor Script Plugin enabled in the project.
3. The `.uasset` records the source file for reimport. Its bytes differ from the original, so `ge-ms check content` reports the binding as `unknown`: cover the use of each asset in the playable and final scenarios.

Data files the game reads at runtime (JSON, text) are not assets. Put them in a folder outside `Content/` and add it to packaging in `DefaultGame.ini`:

```ini
[/Script/UnrealEd.ProjectPackagingSettings]
+DirectoriesToAlwaysStageAsUFS=(Path="Data")
```

## Images

- Imported as `UTexture2D`. For pixel art, after import set Filter Nearest (or texture group `2D Pixels (unfiltered)`), Mip Gen Settings `NoMipmaps` and Compression `UserInterface2D (RGBA)`, in the editor or by editor Python on the imported texture.
- 2D sprites use the Paper2D plugin: a `UPaperSprite` per frame, cut from the texture with its source region and a custom pivot at the source origin, and a `UPaperFlipbook` that lists the sprites with the source frames per second. Create them in the editor or with editor Python after the textures exist; confirm the pivot convention in the sprite editor.
- Paper2D lies in the X–Z plane, and `Pixels per unit` (1 by default) sets the scale. Record the conversion from source pixels in the plan.
- UI images: a UMG `Image` widget with the texture as its brush.

## Audio

- WAV is the safe format and imports as `USoundWave`. Check the engine version before mapping OGG, FLAC or AIFF as `import`; MP3 needs a conversion, mapped as `adapt` and recorded.
- Looping is a property of the sound wave (`Looping`). One-shot effects: `UGameplayStatics::PlaySound2D(this, Sound)`. Music: a `UAudioComponent` with the looping wave.

## Fonts

TTF and OTF import as a Font Face used by a Font asset, which UMG text widgets reference. Set the size on the widget. For pixel fonts, check the rendering at the source scale.

## Maps and tiles

- Paper2D tile maps: a `UPaperTileSet` built from the original sheet with the source tile size, and a `UPaperTileMap` with the source layers and cells.
- A level rebuilt from a source room or scene: spawn the actors with editor Python (`unreal.EditorActorSubsystem`) at the converted positions, then save the map. Positions use centimeters; apply the unit and axis conversion recorded in the plan.

## Paths

Asset paths are packages: `Content/Art/Head.uasset` is `/Game/Art/Head`, and its object path is `/Game/Art/Head.Head`. Keep the content mapping targets stable: the import script, the C++ references and the scenarios use the same path.
