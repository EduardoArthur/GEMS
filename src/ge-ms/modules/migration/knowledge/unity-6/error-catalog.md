# Unity 6 error catalog

Find the first line of the failure summary below; match on the quoted phrase, not the whole line. GE-MS routes the `environment` class itself: those are fixed on the machine or in the environment record, never in code or the plan. The other classes guide the implementer's `autofix` or `replan`.

## Machine and batch mode

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `No valid Unity Editor license found` | environment | Batch mode runs without an activated license. | Activate a license for this machine (Unity Hub, or a serial or license server), then run `ge-ms env check`. |
| `cannot open the same project` | environment | Another editor has the project open (`Temp/UnityLockfile`). | Close it; delete a stale lockfile only when no editor is running. |
| `build target was unsupported` | environment | The platform module is not installed for this editor version. | Install the module in Unity Hub, or build the target the plan approved. |
| An SDK, JDK or NDK not found | environment | The platform needs an external SDK. | Install it or set its path in External Tools, then `ge-ms env check`. |

## Compile

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `error CS0246: The type or namespace name` | compile | Missing `using`, missing package (Input System, TextMeshPro, Tilemap), or missing `.asmdef` reference. | Add the `using`, the package in `Packages/manifest.json`, or the assembly reference. |
| `error CS0103: The name 'x' does not exist in the current context` | compile | Typo, undeclared member, or code ported with the source engine's names. | Declare the member or use the Unity API. |
| `error CS1061: 'T' does not contain a definition for 'x'` | compile | A method or property from the source engine, or a removed Unity API. | Use the Unity equivalent from the recipe. |
| `error CS0029: Cannot implicitly convert type` | compile | GML and GDScript are loosely typed; C# is not. | Declare the right type or convert explicitly. |
| `The associated script can not be loaded` | compile | Compile errors stop every script from loading. | Fix the first `error CS` line first. |

## Content and references

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `The referenced script on this Behaviour` ... `is missing` | import | The script GUID resolves to nothing: lost `.meta`, class name different from the file name, or compile errors. | Restore the `.meta`, match the class and file names, fix compile errors. |
| `Broken text PPtr in file` | import | A scene or Prefab references a file ID or GUID that does not exist. | Run `ge-ms check quick`; restore the `.meta` or fix the reference. |
| `GUID [...] for asset '...' conflicts with` | import | Two files share a GUID, usually a copied `.meta`. | Give the copy a new GUID; `ge-ms check quick` lists duplicates. |
| A sprite field shows `Missing (Sprite)` | import | The texture was reimported as Multiple, or its `.meta` changed. | Reference the sliced sprite ID, or set Single mode again. |

## Run and test

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `NullReferenceException: Object reference not set` | test | A serialized field not assigned in the scene or Prefab, or `GetComponent` returned null. | Assign it in the scene, or look it up in `Awake`; check the execution order. |
| `MissingReferenceException` ... `has been destroyed` | test | Access after `Destroy`, often from an event handler. | Unsubscribe in `OnDestroy`; check for null. |
| `couldn't be loaded because it has not been added to the build settings` | test | The scene is not in `EditorBuildSettings.asset`. | Add it to the scene list. |
| `You are trying to read Input using the UnityEngine.Input class` | test | Active Input Handling is the Input System only. | Use the Input System API, or set Active Input Handling to Both. |

When a message is not listed, report its first line and the file it names. Add the case here once its fix is confirmed.
