# Unreal Engine 5 error catalog

Find the first line of the failure summary below; match on the quoted phrase, not the whole line. GE-MS routes the `environment` class itself: those are fixed on the machine or in the environment record, never in code or the plan. The other classes guide the implementer's `autofix` or `replan`. In long UnrealBuildTool and AutomationTool logs, the first `error` line above `BUILD FAILED` is the one that matters.

## Machine and toolchain

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `valid installation of Visual Studio` | environment | No C++ toolchain: Visual Studio with the game development with C++ workload, or the MSVC version this engine needs. | Install it, then run `ge-ms env check`. |
| A Windows SDK not found | environment | The SDK version the engine needs is missing. | Install it with the Visual Studio installer. |
| `cannot be compiled while the engine is running` | environment | An open editor holds the modules (Live Coding). | Close the editor before building the editor target. |
| `modules are missing or built with a different engine version` | environment | The editor target was never built for this engine. | Add the editor target build (`Build.bat <Game>Editor ...`) as a preflight in `migration-environment.json`. |

## Header tool and C++

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `.generated.h file should always be the last #include` | compile | An include after `<File>.generated.h`. | Move it before; `ge-ms check quick` reports it. |
| `Couldn't find parent type for` | compile | Misspelled base class, or its module is missing from `Build.cs`. | Fix the name, add the module dependency. |
| `Missing '*' in Expected a pointer type` | compile | A `UObject` member declared by value. | Use `TObjectPtr<T>` (or a raw pointer) under `UPROPERTY()`. |
| `error C2065: ... undeclared identifier` | compile | Missing include or a typo. | Include the header that declares it. |
| `error C2027: use of undefined type` | compile | Only a forward declaration is visible. | Include the header in the `.cpp`. |
| `error LNK2019: unresolved external symbol` | compile | Module dependency missing from `Build.cs`, a class without the `<MODULE>_API` export, or a declared function without a definition. | Add the module, export the class, define the function. |

## Content

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `Failed to load '/Game/` ... `Can't find file` | import | Wrong package path, or the import script did not run. | Run `unreal-import.py`; check the `/Game/...` path against `Content/`. |
| `LogCook: Error` | import | A map or asset references something missing or broken. | Fix the asset named on that line, then cook again. |
| An asset loaded only at runtime is missing from the package | import | Nothing references it, so the cook skipped it. | Reference it from a cooked asset, or add its folder to the directories to always cook. |

## Run and test

| Message contains | Class | Cause | Fix |
| --- | --- | --- | --- |
| `Accessed None trying to read property` | test | A Blueprint reference not set in the map or the Blueprint defaults. | Set it, or check `IsValid` before use. |
| `EXCEPTION_ACCESS_VIOLATION reading address 0x0000000000000000` | test | Null dereference in C++, usually a component or `UPROPERTY` never assigned. | Create components in the constructor; check with `IsValid`. |
| `Automation Test Failed` or a failed `TestEqual` | test | The ported behavior differs from the scenario. | Compare with the source code named by the `src:` annotation. |

When a message is not listed, report its first line and the file it names. Add the case here once its fix is confirmed.
