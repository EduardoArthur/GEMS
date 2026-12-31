# Route engine work

Read `target_engine` and `engine_specialists` in `_ge-ms/_config/project-config.yaml`. Each active entry has an `id`, an `action`, and `use_when` guidance. Load only `_ge-ms/migration/agents/<id>.md` and the matching action. Dispatch to the registered `ge-ms-<id>` agent or explicitly hand off to a session acting as that role.

- For script work that matches the destination language, use the engine's `implement` lead as the implementation specialist. Reuse its session for related units when available. The assigned implementer also handles scoped asset copying and final technical delivery.
- When a specific engine question remains unresolved, select one `consult` entry whose responsibility covers it. Use the engine coordinator for dependencies that cross domains, such as a native class and its editor-configured asset. A consultation returns a recommendation to the owner of the work.
- Use `engine-specialist` for source-engine questions outside the installed destination roles, unsupported target languages, or an installation without the matching entry.

Pass only the approved unit or bounded question, relevant paths, plan revision and expected result. The implementer opens the attempt under their registered agent name, applies the edits, and publishes results. Consultations perform scoped read-only inspection. The Orchestrator records decisions and dispatches the next role. The Equivalence Verifier reviews the delivered candidate and reuses compatible evidence.
