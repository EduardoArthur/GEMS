# GameMaker error catalog

Find the first line of the failure summary below. Messages vary between runtime versions; match on the quoted phrase, not the whole line. Confirm each fix against the pinned IDE and runtime.

## Before any build

| Symptom | Class | Cause | Fix |
| --- | --- | --- | --- |
| `ge-ms check quick` reports `gamemaker-event-unregistered` | import | An event `.gml` file is not in its object's `eventList`; GameMaker ignores it. | Run `ge-ms project register`. |
| `ge-ms check quick` reports `gamemaker-registration` | import | A resource record is not in the `.yyp`; the IDE does not load it. | Run `ge-ms project register`. |
| `ge-ms check quick` reports `gamemaker-parse` | import | A `.yy` or `.yyp` record is not valid JSON after removing trailing commas. | Rewrite it from an existing record of the same type. |
| `ge-ms check quick` reports `gamemaker-resource-path` | import | A record points to a `.yy` that does not exist (renamed or not copied). | Fix the path or copy the resource folder. |

## Build (Igor) and environment

| Symptom | Class | Cause | Fix |
| --- | --- | --- | --- |
| The Igor executable is not found | environment | Wrong runtime folder, or the runtime matching the IDE is not installed. | Install the runtime in the IDE and point `migration-environment.json` at its Igor. |
| A license, login or user-folder error | environment | Command-line builds need the signed-in user folder and a license for the target. | Pass the user folder in the build command and sign in through the IDE once. |
| A missing SDK or toolchain for the target | environment | The platform target (for example YYC or a console) needs an SDK. | Install it or build the VM target that the plan approved. |

## Compile and run

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `not set before reading it` | test | A variable read before the Create event (or a script) assigned it. | Initialize it in Create, or check the event order the source used. |
| `Unable to find any instance for object index` | test | Code addresses an object with no instance in the room. | Check the room's instances and `instance_exists`. |
| `trying to index a variable which is not an array` | test | A value used as an array was not created as one. | Create it with `[]` or `array_create`. |
| A syntax error naming an object, event and line | compile | GML syntax in that event file. | Open the event file named in the message; the line number is relative to it. |

When a message is not listed, report its first line and the event file it names. Add the case here once its fix is confirmed.
