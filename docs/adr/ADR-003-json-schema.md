# ADR-003 — Validate structured records with JSON Schema and AJV

**Status** Accepted

## Context

GEMS reads YAML definitions for agents, workflows, modules, and engine profiles. The CLI also reads structured migration records for setup, diagnosis, planning, implementation, and verification.

## Decision

Use JSON Schema Draft 2020-12 and AJV to validate the shape of these documents. Keep the schemas in `tools/validator/schema/` and use `urn:gems:schema:` identifiers. Check cross-record requirements, such as candidate identity and handoff prerequisites, in the migration contracts.

## Consequences

The schemas can be used by the CLI, editors, and external tooling. A structurally valid record still needs to satisfy the contract for its migration phase. Revisit this choice if a supported format or tool requires a validation feature the project cannot express with the existing schemas and contracts.
