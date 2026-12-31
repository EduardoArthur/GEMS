# Godot 4 error catalog

Find the first line of the failure summary in the left column. The class is the route GE-MS applies: `environment` failures are fixed in the environment record or on the machine, never in code or the plan.

| Message starts with | Class | Cause | Fix |
| --- | --- | --- | --- |
| `No export template found at the expected path` | environment | Export templates for this exact editor version are not installed. | Install them (Editor → Manage Export Templates, or the matching `.tpz`), then run `ge-ms env check`. |
| ``This project doesn't have an `export_presets.cfg` file at its root`` | environment | The export ran before `ge-ms env check` added the preset; Godot was found and ran. | Run `ge-ms env check`: it adds every preset the export commands name. If it cannot tell the platform, name the preset after it. |
| `Invalid export preset name` or no preset found | environment | The command names a preset that `export_presets.cfg` lacks, for example a name used only in a plan command. | Use the same preset name in every export command of `migration-environment.json` and run `ge-ms env check`, which adds a missing preset. |
| `Failed loading resource: res://...` | import | Wrong path or case, file not copied, or project not imported yet. | Run `ge-ms check quick`; copy with `ge-ms assets transfer`; run the `--import` preflight. |
| `Cannot open file 'res://...'` | import | Same as above, for scripts and scenes. | Same as above. |
| `Could not find type "X" in the current scope` | import | The `class_name` registry is stale, or the script declaring `X` is missing. | Run the `--import` preflight; check the `class_name` line. |
| `Parse Error: Identifier "x" not declared in the current scope` | compile | Typo, missing member, or an autoload not registered in `[autoload]`. | Declare it, fix the name, or register the autoload. |
| `Parse Error: ... "export"` or `"onready"` | compile | Godot 3 keywords. | Use `@export` and `@onready`. |
| `Nonexistent function 'instance'` | compile | Godot 3 API. | `instantiate()`. |
| `yield` is not recognized | compile | Godot 3 coroutine. | `await signal_name` or `await get_tree().create_timer(t).timeout`. |
| `connect(...)` with a string method name fails | compile | Godot 3 signal syntax. | `node.signal_name.connect(_on_method)`. |
| `KinematicBody2D` or `move_and_slide(velocity)` errors | compile | Godot 3 physics API. | `CharacterBody2D`; set `velocity`, then call `move_and_slide()` without arguments. |
| `Attempt to call function 'x' in base 'null instance'` | test | A node path (`$Path`, `@onready`) does not match the scene tree, or the node is not in the tree yet. | Compare the path with the `.tscn` node names; access children in `_ready()`. |
| `Invalid access to property or key 'x' on a base object of type 'null instance'` | test | Same cause as above. | Same fix as above. |
| `Parse Error` inside a `.tscn` or `.tres` | import | Malformed scene or resource file. | Rewrite it with the forms in project-format.md and run `ge-ms check quick`. |

When a message is not listed, report its first line and the file it names. Add the case here once its fix is confirmed.
