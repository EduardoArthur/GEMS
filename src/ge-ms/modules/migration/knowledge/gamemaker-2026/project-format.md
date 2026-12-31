# GameMaker project format

Load this file when GameMaker is the source or the destination. The record format changes between IDE versions: confirm field names against the files of the pinned version instead of writing them from memory.

## Records

- `<Name>.yyp` lists every resource: `"resources": [{"id": {"name": "spr_head", "path": "sprites/spr_head/spr_head.yy"}}]`, plus `RoomOrderNodes` (room order) and folders.
- Each resource lives in `<type folder>/<name>/<name>.yy`: `sprites`, `objects`, `rooms`, `scripts`, `sounds`, `fonts`, `tilesets`, `sequences`, `paths`, `shaders`, `timelines`, `notes`, `extensions`.
- Records are JSON with trailing commas. Newer IDE versions add type headers such as `"$GMObject":""` and `"%Name"`; older 2.3 records only carry `resourceType` and `resourceVersion`.
- As a destination, copy an existing record of the same type from the template project and edit it. `ge-ms project register` adds new resources to the `.yyp` and new event files to their object's `eventList`, copying an entry the project already has so the format matches the IDE version. `ge-ms check quick` reports unregistered resources, event files the IDE would ignore and missing paths.

## Objects

`objects/<obj>/<obj>.yy` holds `spriteId`, `parentObjectId`, `persistent`, `visible`, object variables (`properties`) and `eventList`. Each event's code is a `.gml` file in the same folder:

| File | Event |
| --- | --- |
| `Create_0.gml` | Create |
| `Destroy_0.gml` / `CleanUp_0.gml` | Destroy / Clean Up |
| `Step_1.gml`, `Step_0.gml`, `Step_2.gml` | Begin Step, Step, End Step |
| `Alarm_<n>.gml` | Alarm n (counts steps) |
| `Draw_0.gml` / `Draw_64.gml` | Draw / Draw GUI |
| `Collision_<object>.gml` | Collision with that object |
| `Keyboard_<key>.gml`, `KeyPress_<key>.gml`, `KeyRelease_<key>.gml` | Key held, pressed, released |
| `Other_4.gml`, `Other_5.gml` | Room Start, Room End |
| `Other_2.gml`, `Other_3.gml` | Game Start, Game End |
| `Other_7.gml` | Animation End |
| `Other_10.gml` to `Other_25.gml` | User Events 0 to 15 |

In `eventList`, `eventType` numbers follow the same events: 0 Create, 1 Destroy, 2 Alarm, 3 Step, 4 Collision, 5 Keyboard, 6 Mouse, 7 Other, 8 Draw, 9 Key Press, 10 Key Release, 12 Clean Up.

## Sprites

`sprites/<spr>/<spr>.yy` holds `frames` (one GUID-named PNG per frame in the sprite folder, with layer images under `layers/`), `xorigin`/`yorigin`, size, bounding box and collision kind, and an embedded sequence whose `playbackSpeed` uses `playbackSpeedType` 0 (frames per second) or 1 (frames per game frame). `image_speed` in code multiplies that speed.

## Rooms

`rooms/<rm>/<rm>.yy` holds `roomSettings` (`Width`, `Height`, `persistent`), `layers` (instance layers with `instances` at `x`, `y` with `objectId`, scale, rotation and optional creation code; tile layers with serialized or compressed tile data; background layers), `instanceCreationOrder` and `views`. Room creation code is `RoomCreationCode.gml`; instance creation code is `InstanceCreationCode_<instance>.gml`.

## Game speed and scripts

- Logic runs once per step at the game speed, set in `options/main/options_main.yy` (`option_game_speed`, usually 60).
- Scripts are `scripts/<scr>/<scr>.gml` with `function name(arguments) { ... }` declarations, plus the `.yy` record.
- Global state lives in `global.<name>` and in persistent objects.
