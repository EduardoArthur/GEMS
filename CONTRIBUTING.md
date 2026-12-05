# Contributing to GEMS

GEMS uses Node.js 20 or newer. Use the local CLI and package checks to verify changes before opening a pull request.

## How to Contribute

### Reporting Bugs

1. Check if the bug has already been reported in [Issues](https://github.com/EduardoArthur/GEMS/issues)
2. If not, create a new issue with:
   - Clear title and description
   - Steps to reproduce
   - Expected vs actual behavior
   - Environment details (OS, Node version, etc.)

### Suggesting Features

1. Check existing [Issues](https://github.com/EduardoArthur/GEMS/issues) for similar suggestions
2. Create a new issue with:
   - Clear description of the feature
   - Use case and benefits
   - Possible implementation approach

### Pull Requests

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Make your changes
4. Run `npm test` and `npm run validate:schemas`. On Windows with Node 20, run the tests from Git Bash (`node --test tests/unit/*.test.js tests/integration/*.test.js`), because `cmd` does not expand the globs.
5. Run `npm run lint` and `npm run test:package`.
6. Commit with clear messages
7. Push and create a Pull Request

## Development Setup

```bash
npm install
npm start -- --help
```

See the [packaging guide](docs/NPM-PUBLISH-GUIDE.md) to exercise the distribution in a destination project.

## Code Style

- Use ES Modules (import/export)
- Follow ESLint configuration
- Use Prettier for formatting
- Write clear comments for complex logic
- Use meaningful variable names

## Commit Messages

Use conventional commits:

- `feat:` New feature
- `fix:` Bug fix
- `docs:` Documentation
- `style:` Formatting
- `refactor:` Code refactoring
- `test:` Tests
- `chore:` Maintenance

Example: `feat: extend Unreal migration diagnostics`

## Project Structure

```
gems/
├── bin/             # GEMS CLI entry point
├── src/
│   ├── cli/         # Installation and migration commands
│   └── gems/        # Installer, agents, engine profiles, and migration workflow
├── tools/
│   ├── installer/   # Agent compilation, file operations, and IDE integration
│   └── validator/   # Agent, workflow, profile, and artifact schemas
├── research/        # Experiment harness, protocol and ablation specifications
├── scripts/         # Markdown lint and schema validation
├── docs/            # Documentation
└── tests/           # Unit, integration, package and harness tests
```

## Questions?

Feel free to open an issue for any questions.

Thank you for contributing! 🎮
