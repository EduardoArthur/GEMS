import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { withSandbox } from '../helpers/sandbox.js';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const packageName = 'ge-ms';

test('packs and installs the GE-MS CLI with its assets and runs the migration contracts', async () => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run this check with npm run test:package.');

  await withSandbox(async ({ path }) => {
    const destination = join(path, 'destination project');
    const source = join(path, 'source fixture');
    const cache = join(path, 'npm-cache');
    const npm = (cwd, args, exitCode = 0) => {
      const result = spawnSync(process.execPath, [npmCli, '--offline', '--cache', cache, ...args], {
        cwd, encoding: 'utf8'
      });
      if (result.error) throw result.error;
      assert.equal(result.status, exitCode, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
      return result.stdout;
    };
    const packed = JSON.parse(npm(repository, ['pack', '--pack-destination', path, '--json']));
    const pack = Array.isArray(packed) ? packed[0] : packed[packageName];
    assert.ok(pack, 'npm did not report the GE-MS archive.');
    const packageFiles = new Set(pack.files.map(file => file.path));
    assert.equal(pack.name, packageName);
    for (const file of ['bin/ge-ms.js', 'README.md', 'LICENSE', 'CHANGELOG.md', 'src/ge-ms/installer.js',
      'src/ge-ms/engine-profiles/gamemaker-2026/engine-profile.yaml',
      'src/ge-ms/engine-profiles/gamemaker-2026/agents/gamemaker-gml-lead.agent.yaml',
      'src/ge-ms/engine-profiles/unreal-5/adapter.js', 'src/ge-ms/assistants/claude-usage.js',
      'src/ge-ms/modules/migration/knowledge/unity-6/error-catalog.md',
      'src/ge-ms/modules/migration/templates/plan.json', 'tools/validator/schema/migration-artifact.schema.json']) {
      assert.ok(packageFiles.has(file), `Archived file is missing: ${file}`);
    }
    // Only what the CLI needs at runtime is published: no docs, tests, research, scripts or folder READMEs.
    const runtime = /^(?:package\.json|README\.md|LICENSE|CHANGELOG\.md|bin\/ge-ms\.js|src\/.+|tools\/installer\/lib\/[^/]+\.js|tools\/validator\/(?:validator\.js|schema\/[^/]+\.json))$/;
    assert.deepEqual([...packageFiles].filter(file => !runtime.test(file)), []);
    assert.deepEqual([...packageFiles].filter(file => file.startsWith('bin/')), ['bin/ge-ms.js']);
    assert.deepEqual([...packageFiles].filter(file => file.startsWith('src/cli/')).sort(), [
      'src/cli/commands/ge-ms-install.js', 'src/cli/commands/ge-ms-migration.js', 'src/cli/ge-ms.js'
    ]);

    await mkdir(destination);
    await mkdir(source);
    const projectFile = join(destination, 'Fixture.uproject');
    const project = '{"FileVersion":3}\n';
    const originalInstructions = '# Fixture instructions\n\nPreserve the project naming conventions.\n';
    await writeFile(projectFile, project);
    await writeFile(join(destination, 'AGENTS.md'), originalInstructions);
    await writeFile(join(source, 'project.godot'), 'Source fixture\n');
    await writeFile(join(destination, 'package.json'), '{"name":"ge-ms-package-test","private":true}\n');
    // Reuse locally installed dependencies so the tarball check can run offline.
    await cp(join(repository, 'node_modules'), join(destination, 'node_modules'), {
      recursive: true, verbatimSymlinks: true
    });
    npm(destination, ['install', '--no-save', '--no-package-lock', '--no-audit', '--no-fund', join(path, pack.filename)]);

    const localMetadata = JSON.parse(await readFile(join(destination, 'node_modules', packageName, 'package.json')));
    assert.equal(localMetadata.name, packageName);
    assert.deepEqual(localMetadata.bin, { 'ge-ms': './bin/ge-ms.js' });
    assert.equal(localMetadata.scripts.prepare, undefined);
    // npm resolves the command once; the other calls run the same installed entry without npm's startup time.
    assert.equal(npm(destination, ['exec', '--', 'ge-ms', '--version']).trim(), pack.version);
    const entry = join(destination, 'node_modules', packageName, localMetadata.bin['ge-ms']);
    function gems(args, exitCode = 0, input) {
      const result = spawnSync(process.execPath, [entry, ...args], { cwd: destination, encoding: 'utf8', input });
      if (result.error) throw result.error;
      assert.equal(result.status, exitCode, `ge-ms ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
      return result.stdout;
    }
    const json = (args, exitCode) => JSON.parse(gems(args, exitCode));
    assert.match(gems(['install', '--help']), /gamemaker-2026/);
    assert.match(gems(['reinstall', '--help']), /--profile/);
    gems(['reinstall', '--yes'], 1);
    gems(['install', '--yes'], 1);
    gems(['install', '--yes', '--ide', 'codex']);
    const tokenStream = [
      { type: 'thread.started', thread_id: 'package-test' },
      { type: 'turn.started' },
      { type: 'turn.completed', usage: { input_tokens: 23, cached_input_tokens: 10, output_tokens: 7 } }
    ].map(JSON.stringify).join('\n');
    const usage = JSON.parse(gems(['usage', 'import', '-', '--phase', 'diagnosis'], 0, tokenStream));
    assert.equal(usage.tokens.total_tokens, 30);
    assert.equal(json(['usage', 'report']).by_phase.diagnosis.runs, 1);
    assert.deepEqual(json(['status']).attempts, []);
    const blockedHandoff = gems(['handoff'], 1);
    assert.match(blockedHandoff, /Migration handoff.*diagnosis.*planning/);
    assert.match(blockedHandoff, /Missing output artifact: migration-setup\.json/);
    assert.equal(json(['status']).sequence, 1);
    const gitignore = await readFile(join(destination, '.gitignore'), 'utf8');
    assert.match(gitignore, /^\/Binaries\/$/m);
    assert.match(gitignore, /^\*\.slnx$/m);

    const manifestFile = join(destination, '_ge-ms/_config/manifest.yaml');
    const manifest = yaml.load(await readFile(manifestFile, 'utf8'));
    assert.equal(manifest.ge_ms_version, pack.version);
    assert.equal(manifest.artifacts.filter(file => file.endsWith('.toml')).length, 10);
    assert.ok(manifest.artifacts.includes('.codex/agents/ge-ms-ue5-programmer-lead.toml'));
    assert.ok(!manifest.artifacts.includes('.codex/agents/ge-ms-unity-csharp-lead.toml'));
    assert.equal(manifest.artifacts.filter(file => file.endsWith('/workflow.yaml')).length, 4);
    await Promise.all(manifest.artifacts.map(file => access(join(destination, file))));

    const fromTemplate = async (name, changes) => ({
      ...JSON.parse(await readFile(join(destination, '_ge-ms/migration/templates', `${name}.json`), 'utf8')),
      ...changes
    });
    const output = async (name, data) => {
      const file = join(destination, '_ge-ms-output', name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(data));
    };
    const advance = (phase, exitCode) => json(['advance', '--phase', phase, '--actor', 'ge-ms-orchestrator'], exitCode);
    await output('migration-setup.json', await fromTemplate('setup', {
      source_path: source, source_engine: 'godot-4', source_version: '4.5.1',
      target_engine: 'unreal-5', target_version: '5.8.4', platform: 'Windows desktop'
    }));
    const sourceMap = 'levels/first.json';
    const map = '{"tiles":[1,2,3]}';
    await mkdir(join(source, 'levels'));
    await writeFile(join(source, sourceMap), map);
    await output('migration-diagnosis.json', await fromTemplate('diagnosis', {
      source_revision: 'fixture-1',
      authored_content: [{ id: 'first-map', kind: 'map', path: sourceMap, sha256: createHash('sha256').update(map).digest('hex') }],
      excluded_content: []
    }));
    assert.match(json(['handoff', '--format', 'json'], 1).blockers.join(), /Run ge-ms source scan/);
    assert.equal(json(['source', 'scan']).totals.files, 2);
    assert.match(json(['handoff', '--format', 'json'], 1).blockers.join(), /Missing output artifact: migration-environment\.json/);
    const simulated = [process.execPath, '-e', 'console.log("Simulated packaged command")'];
    const environment = await fromTemplate('environment', {});
    environment.tools = [{ id: 'engine', command: [process.execPath], version_args: ['--version'] }];
    environment.checks = environment.checks.map(check => ({ ...check, command: simulated }));
    await output('migration-environment.json', environment);
    assert.equal(json(['env', 'check']).passed, true);
    const readyHandoff = json(['handoff', '--format', 'json']);
    assert.equal(readyHandoff.passed, true);
    assert.equal(readyHandoff.recipient, 'Migration Planner');
    assert.equal(readyHandoff.sequence, 3);
    const diagnosisAdvance = advance('diagnosis');
    assert.equal(diagnosisAdvance.next, 'planning');
    assert.equal(diagnosisAdvance.usage.phase_total.observed_tokens.total_tokens, 30);
    assert.equal(diagnosisAdvance.usage.migration_total.observed_tokens.total_tokens, 30);
    await access(join(destination, '_ge-ms-output', diagnosisAdvance.usage.path));
    const plan = await fromTemplate('plan', {});
    const playableUnit = plan.units.find(unit => unit.id === plan.playable_validation_unit);
    const finalUnit = plan.units.find(unit => unit.id === plan.final_validation_unit);
    assert.ok(finalUnit.technical_checks.every(check => check.uses && !check.command));
    await output('migration-plan.json', plan);
    assert.equal(advance('planning', 1).passed, false);
    const review = gems(['plan', 'review']);
    assert.match(review, /Migration plan.*r1/);
    assert.match(review, /First playable observation.*first.playable/);
    assert.match(review, /Final build and tests.*delivery/);
    assert.match(review, /## Implementation units/);
    assert.match(review, /## Equivalence criteria/);
    const { digest } = json(['plan', 'review', '--format', 'json']);
    assert.ok(review.includes(digest));
    json(['approve', '--revision', plan.revision, '--digest', digest, '--actor', 'developer']);
    assert.equal(advance('planning').next, 'implementation');

    const unit = playableUnit;
    const implementer = 'ge-ms-ue5-programmer-lead';
    const attempt = json(['attempt', 'start', '--unit', unit.id, '--actor', implementer]);
    const destinationFile = join(destination, unit.paths[0]);
    await mkdir(dirname(destinationFile), { recursive: true });
    await writeFile(destinationFile, 'Candidate fixture\n');
    const destinationMap = join(destination, plan.content_mappings[0].target);
    await mkdir(dirname(destinationMap), { recursive: true });
    await writeFile(destinationMap, map);
    assert.deepEqual(json(['resume']).changed_paths, unit.paths);
    assert.deepEqual(json(['assets', 'transfer', '--actor', implementer]).counts, { identical: 1 });
    assert.equal(json(['check', 'quick', '--actor', implementer]).passed, true);
    for (const check of unit.technical_checks.filter(item => item.uses)) {
      assert.equal(json(['attempt', 'run', attempt.id, '--check', check.id, '--actor', implementer]).outcome, 'passed');
    }
    const observation = 'observations/first-playable.json';
    await output(observation, { scene: 'original stage', action: 'move', result: 'movement observed in the editor' });
    await output(`attempts/${attempt.id}.json`, await fromTemplate('implementation', {
      attempt_id: attempt.id, unit_id: unit.id, plan_revision: plan.revision, candidate_revision: 'candidate-1',
      outcome: 'passed',
      technical_checks: unit.technical_checks.map(check => ({ ...check, outcome: 'passed', evidence: [observation] }))
    }));
    json(['attempt', 'finish', attempt.id, '--actor', implementer]);
    const final = json(['attempt', 'start', '--unit', finalUnit.id, '--actor', implementer]);
    const reviewValidation = json(['attempt', 'review-validation', final.id]);
    assert.equal(reviewValidation.approved, false);
    json(['attempt', 'approve-validation', final.id, '--digest', reviewValidation.digest, '--actor', 'developer']);
    const executed = finalUnit.technical_checks.map(check =>
      json(['attempt', 'run', final.id, '--check', check.id, '--actor', implementer]));
    assert.ok(executed.every(check => check.outcome === 'passed'));
    await output(`attempts/${final.id}.json`, await fromTemplate('implementation', {
      attempt_id: final.id, unit_id: finalUnit.id, plan_revision: plan.revision, candidate_revision: 'candidate-2',
      outcome: 'passed', technical_checks: finalUnit.technical_checks.map(check => ({
        ...check, outcome: 'passed'
      }))
    }));
    json(['attempt', 'finish', final.id, '--actor', implementer]);
    assert.equal(advance('implementation').next, 'verification');
    const criterion = plan.criteria[0];
    const verdict = await fromTemplate('verification', {
      plan_revision: plan.revision, candidate_revision: 'candidate-2', attempt_id: final.id,
      results: [{ criterion_id: criterion.id, outcome: 'passed', evidence: [executed[1].evidence.path], notes: 'Simulated result' }]
    });
    await output('migration-verification.json', verdict);
    assert.equal(json(['validate'], 1).passed, false);
    gems(['verification', 'submit', '--actor', 'ge-ms-orchestrator'], 1);
    json(['verification', 'submit', '--actor', 'ge-ms-equivalence-verifier']);
    await output('migration-verification.json', { ...verdict, changed: true });
    assert.equal(json(['validate'], 1).passed, false);
    await output('migration-verification.json', verdict);
    assert.equal(advance('verification').next, 'complete');
    const before = json(['status']);
    gems(['install', '--yes']);
    assert.deepEqual(json(['status']), before);
    assert.ok((await readFile(join(destination, 'AGENTS.md'), 'utf8')).startsWith(originalInstructions));
    assert.equal(await readFile(projectFile, 'utf8'), project);
    assert.equal(await readFile(join(source, 'project.godot'), 'utf8'), 'Source fixture\n');
    assert.match(gems(['reinstall', '--yes', '--ide', 'claude-code', '--profile', 'audit']), /reinstalled.*Claude Code.*audit/);
    assert.deepEqual(json(['status']), before);
    assert.equal(yaml.load(await readFile(manifestFile, 'utf8')).project.validation_profile, 'audit');
    assert.match(await readFile(join(destination, 'CLAUDE.md'), 'utf8'), /_ge-ms\/core\/agents\/ge-ms-orchestrator\.md/);
    assert.match(await readFile(join(destination, '.claude/agents/ge-ms-source-analyst.md'), 'utf8'), /name: ge-ms-source-analyst/);
    assert.match(await readFile(join(destination, '.claude/agents/ge-ms-ue5-systems-specialist.md'), 'utf8'), /ue5-systems-specialist\.md/);
  }, 'ge-ms-package');
});
