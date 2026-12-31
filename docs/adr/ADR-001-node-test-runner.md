# ADR-001 — Use the Node.js test runner

**Status** Accepted

## Context

GE-MS needs to test the CLI, file operations, agent generation, migration contracts, and npm installation across supported platforms. The project uses native ES modules and requires Node.js 20 or newer.

## Decision

Use `node:test` and `node:assert/strict` for unit, integration, and package tests. Use `c8` to collect coverage in development.

## Consequences

The test suite uses the same module system as the CLI and adds no test framework to runtime dependencies. Tests create temporary destination projects to exercise installation and migration records. Package tests run the tarball in an isolated fixture. Revisit this choice if a concrete testing requirement exceeds the built-in runner's capabilities.
