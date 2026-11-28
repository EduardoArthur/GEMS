# GEMS installer tools

The [GEMS installer](../../src/gems/installer.js) installs and compiles the migration agents, writes engine profiles, initializes migration history, and records the distributed files in its manifest.

The helpers in `lib/` handle file operations, module copies, agent Markdown, managed IDE instructions, and engine-specific ignore rules. See the [installation guide](../../README.md#install-in-a-destination-project) for the CLI and reinstallation behavior.
