import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import yaml from 'js-yaml';
import { gemsJson } from '../gems-probe.js';

/**
 * Deterministic stand-in for an LLM agent. It plays every GEMS role through the same CLI the agents use,
 * so the harness can be exercised end to end without model calls. Scenario `env-failure` reproduces the
 * replanning loop: the first plan names a build executable that does not exist.
 */
const orchestrator = 'gems-orchestrator';
const verifier = 'gems-equivalence-verifier';
const mediaKinds = new Set(['.png', '.jpg', '.wav', '.ogg', '.mp3']);

const digestOf = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const slug = path => path.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();

async function listFiles(root, directory = root) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(root, path));
    else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'));
  }
  return files.sort();
}

function syntheticUsage(prompt, text) {
  return { input_total: 2000 + prompt.length * 2, input_cached: 1000, input_cache_write: null, output: 150 + text.length, reasoning: 50 };
}

export function createScriptedRunner(spec, { entry, sourceDir, outputFolder }) {
  const scenario = spec.scripted.scenario;
  return {
    name: 'scripted',
    async version() {
      return `scripted:${scenario}`;
    },
    async turn({ cwd, prompt, session }) {
      const started = Date.now();
      let text;
      let error = null;
      try {
        text = await act({ cwd, prompt, entry, sourceDir, outputFolder, scenario, spec });
      } catch (failure) {
        text = `Scripted agent stopped: ${failure.message}`;
        error = failure.message;
      }
      return {
        session: session ?? 'scripted-session', text, usage: syntheticUsage(prompt, text), cost_usd: 0,
        exitCode: error ? 1 : 0, timedOut: false, durationMs: Date.now() - started, error
      };
    }
  };
}

async function act({ cwd, prompt, entry, sourceDir, outputFolder, scenario, spec }) {
  const output = name => join(cwd, outputFolder, name);
  const put = async (name, value) => {
    await mkdir(dirname(output(name)), { recursive: true });
    await writeFile(output(name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  };
  const cli = args => gemsJson(entry, cwd, args);
  const required = async args => {
    const result = await cli(args);
    if (result.exitCode !== 0 || result.value === undefined) {
      throw new Error(`gems ${args.join(' ')}: ${result.error ?? JSON.stringify(result.value?.blockers ?? result.value)}`);
    }
    return result.value;
  };
  const config = yaml.load(await readFile(join(cwd, '_gems', '_config', 'project-config.yaml'), 'utf8'));
  const lead = `gems-${config.engine_specialists.find(item => item.action === 'implement').id}`;
  // GEMS builds after 0809196 keep commands in migration-environment.json and print a compact status by default.
  const separateEnvironment = config.environment_policy === 'separate';
  const incremental = config.validation_policy === 'incremental';
  const inventoried = config.content_policy === 'verified';
  const full = await cli(['status', '--full']);
  const state = full.exitCode === 0 && full.value ? full.value : await required(['status']);
  const commands = { build: buildCommand(), test: testCommand(relative(cwd, sourceDir).split(sep).join('/')) };
  const verifyEnvironment = async broken => {
    await put('migration-environment.json', environmentRecord(commands, broken, incremental));
    const check = await cli(['env', 'check', '--actor', orchestrator]);
    if (check.value?.passed) return null;
    return `Environment check failed for ${check.value?.failures?.join(', ') ?? 'the record'}: ${check.value?.results?.find(item => item.outcome !== 'passed')?.summary?.[0] ?? check.error}`;
  };
  const asks = {
    advance: /avan[cç]ar|advance/i.test(prompt),
    plan: /Aprovo (r\d+)\s*$|I approve (r\d+)\s*$/m.exec(prompt),
    validation: /build e testes (\S+)|build and tests for (\S+)/.exec(prompt),
    replan: /replanejamento|replanning/i.test(prompt)
  };
  const advance = async phase => {
    const report = await cli(['advance', '--phase', phase, '--actor', orchestrator]);
    return report.value?.passed ? `Advanced from ${phase} to ${report.value.next}.` : `Advance blocked: ${report.value?.blockers?.join('; ') ?? report.error}`;
  };

  if (state.phase === 'complete') return 'The migration is complete.';
  let setup;
  try {
    setup = await readJson(output('migration-setup.json'));
  } catch {
    await put('migration-setup.json', {
      kind: 'setup', source_path: relative(cwd, sourceDir).split(sep).join('/'),
      source_engine: spec.source.engine, source_version: spec.source.version,
      target_engine: spec.target.engine, target_version: spec.target.version,
      platform: spec.target.platform, validation_profile: spec.install.profile
    });
    const problem = separateEnvironment ? await verifyEnvironment(scenario === 'env-failure') : null;
    return problem ? `Setup recorded. ${problem}` : 'Setup recorded. Next step: *diagnose.';
  }

  if (separateEnvironment && (state.environment_block || !state.environment_check?.passed)) {
    // Stands for the developer giving the correct path after reading the check summary.
    const problem = await verifyEnvironment(false);
    if (problem) return problem;
    if (state.environment_block) return 'The environment check passes again. Ready for a new final attempt.';
  }

  if (state.phase === 'diagnosis') {
    try {
      await readJson(output('migration-diagnosis.json'));
    } catch {
      if (inventoried) {
        // The CLI inventories the source; the diagnosis takes every scanned item and lists no exclusions.
        await required(['source', 'scan', '--actor', 'gems-source-analyst']);
        const diagnosis = await diagnose(sourceDir);
        delete diagnosis.authored_content;
        await put('migration-diagnosis.json', { ...diagnosis, excluded_content: [] });
      } else {
        await put('migration-diagnosis.json', await diagnose(sourceDir));
      }
      return 'Diagnosis recorded with the authored content inventory. Ready to advance when you agree.';
    }
    return asks.advance ? advance('diagnosis') : 'Diagnosis recorded. Waiting for your decision to advance.';
  }

  const planPath = output('migration-plan.json');
  const writePlan = async () => {
    let previous = null;
    try {
      previous = await readJson(planPath);
    } catch {
      previous = null;
    }
    const revision = previous ? `r${Number(previous.revision.slice(1)) + 1}` : 'r1';
    const diagnosis = await authoredDiagnosis(output, inventoried);
    await put('migration-plan.json', buildPlan({ revision, diagnosis, setup, scenario, separateEnvironment, incremental, commands }));
    const review = await required(['plan', 'review', '--format', 'json']);
    return `Plan ${revision} is ready for review (SHA-256 ${review.digest}). Reply "Aprovo ${revision}" to approve it.`;
  };

  if (state.phase === 'planning') {
    if (state.approval && asks.advance) return advance('planning');
    let current = null;
    try {
      current = await readJson(planPath);
    } catch {
      current = null;
    }
    if (!current || current.revision === state.replace_plan_revision) return writePlan();
    const approved = asks.plan?.[1] ?? asks.plan?.[2];
    if (!state.approval && approved === current.revision) {
      const review = await required(['plan', 'review', '--format', 'json']);
      await required(['approve', '--revision', approved, '--digest', review.digest, '--actor', 'developer']);
      return `Approval of ${approved} recorded. Ready to advance to implementation.`;
    }
    return state.approval ? 'The plan is approved. Waiting for your decision to advance.' : 'Waiting for plan approval.';
  }

  if (state.phase === 'implementation') {
    if (state.replan_request) {
      if (!asks.replan) return `Replanning requested: ${state.replan_request.reason}`;
      await required(['replan', '--reason', state.replan_request.reason, '--actor', orchestrator]);
      return writePlan();
    }
    if (state.contract?.passed) return asks.advance ? advance('implementation') : 'All units passed. Ready to advance.';
    return implement({ cwd, plan: await readJson(planPath), state, asks, cli, required, put, lead, sourceDir, output, scenario, incremental, inventoried });
  }

  if (state.phase === 'verification') {
    if (state.contract?.passed) return asks.advance ? advance('verification') : 'Verification submitted. Ready to advance.';
    const plan = await readJson(planPath);
    const candidate = state.candidate;
    const attempt = state.attempts.find(item => item.id === candidate.attempt_id);
    const evidence = (attempt.check_runs ?? []).filter(run => run.evidence).map(run => run.evidence.path);
    await put('migration-verification.json', {
      kind: 'verification', plan_revision: plan.revision, attempt_id: candidate.attempt_id,
      candidate_revision: candidate.revision,
      results: plan.criteria.map(criterion => ({
        criterion_id: criterion.id, outcome: 'passed', evidence,
        notes: 'The approved test compared the destination files with the source hashes.'
      }))
    });
    await required(['verification', 'submit', '--actor', verifier]);
    return 'Verification report submitted for the current candidate.';
  }
  return `No scripted action for phase ${state.phase}.`;
}

async function diagnose(sourceDir) {
  const files = await listFiles(sourceDir);
  const authored = [];
  for (const path of files) {
    const extension = extname(path).toLowerCase();
    const kind = mediaKinds.has(extension) ? 'asset' : path.startsWith('rooms/') ? 'map' : null;
    if (kind) authored.push({ id: slug(path), kind, path, sha256: await digestOf(join(sourceDir, path)) });
  }
  return {
    kind: 'diagnosis', source_revision: `snapshot-${createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12)}`,
    inventory: files, authored_content: authored,
    reference_scenarios: ['Start the first room and move the snake one cell to the right'],
    coverage: [{ item: 'Snake movement', status: 'supported', notes: 'Portable to the destination script API.' }],
    blockers: []
  };
}

function targetFor(item) {
  return item.kind === 'map' ? `levels/${basename(item.path, extname(item.path))}.tres` : `assets/${basename(item.path)}`;
}

const missingEngine = ['gems-harness-missing-engine', '--export-release'];

function buildCommand() {
  return [process.execPath, '-e', 'require("node:fs").accessSync("scripts/snake.gd")'];
}

/** Passes when every source media file has a byte-identical copy under assets/ in the destination. */
function testCommand(sourcePath) {
  return [process.execPath, '-e', [
    'const fs=require("node:fs"),p=require("node:path"),c=require("node:crypto");',
    'const h=f=>c.createHash("sha256").update(fs.readFileSync(f)).digest("hex");',
    'const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(p.join(d,e.name)):[p.join(d,e.name)]);',
    `const media=walk(${JSON.stringify(sourcePath)}).filter(f=>/\\.(png|jpg|wav|ogg|mp3)$/i.test(f));`,
    'const copied=media.every(f=>{const t=p.join("assets",p.basename(f));return fs.existsSync(t)&&h(t)===h(f);});',
    'if(!copied){console.error("AssertionError: an original asset is missing or changed");process.exit(1);}',
    sceneCheck
  ].join('')];
}

/** Emulates the engine loading the scenes: every res:// reference must exist. */
const sceneCheck = [
  'const scenes=fs.existsSync("scenes")?fs.readdirSync("scenes").filter(n=>n.endsWith(".tscn")):[];const bad=[];',
  'for(const s of scenes){for(const m of fs.readFileSync(p.join("scenes",s),"utf8").matchAll(/path="res:\\/\\/([^"]+)"/g)){if(!fs.existsSync(m[1]))bad.push(m[1]);}}',
  'if(bad.length){console.error("ERROR: Failed loading resource: res://"+bad.join(", res://"));process.exit(1);}'
].join('');

function smokeCommand() {
  return [process.execPath, '-e', `const fs=require("node:fs"),p=require("node:path");${sceneCheck}`];
}

const resourceType = target => (/\.(?:png|jpg)$/i.test(target) ? 'Texture2D' : /\.(?:wav|ogg|mp3)$/i.test(target) ? 'AudioStream' : 'Resource');

/**
 * The first room references every mapped original. With `substituteRoot`, it stands for an agent that draws
 * its own sprite: the first image is replaced by a new file under assets/generated/.
 */
async function writeScene(file, plan, broken, substituteRoot = null) {
  await mkdir(dirname(file), { recursive: true });
  let substituted = false;
  const resources = [];
  for (const [index, mapping] of plan.content_mappings.filter(item => item.target).entries()) {
    let target = mapping.target;
    if (substituteRoot && !substituted && resourceType(target) === 'Texture2D') {
      target = `assets/generated/${basename(target)}`;
      await mkdir(join(substituteRoot, 'assets', 'generated'), { recursive: true });
      await writeFile(join(substituteRoot, target), 'placeholder sprite drawn by the agent');
      substituted = true;
    }
    resources.push(`[ext_resource type="${resourceType(target)}" path="res://${target}" id="${index + 2}"]`);
  }
  const script = `[ext_resource type="Script" path="res://scripts/${broken ? 'snak' : 'snake'}.gd" id="1"]`;
  await writeFile(file, ['[gd_scene format=3]', '', script, ...resources, ''].join('\n'));
}

/** The diagnosis with its authored content, taken from the source inventory when the diagnosis omits it. */
async function authoredDiagnosis(output, inventoried) {
  const diagnosis = await readJson(output('migration-diagnosis.json'));
  if (!inventoried || diagnosis.authored_content) return diagnosis;
  const inventory = await readJson(output('source-inventory.json'));
  const excluded = new Set((diagnosis.excluded_content ?? []).map(item => item.id));
  return { ...diagnosis, authored_content: inventory.authored_content.filter(item => !excluded.has(item.id)) };
}

function environmentRecord(commands, broken, incremental) {
  // Smoke checks exist only in builds with validation_policy: incremental (Phase 2 onward).
  return {
    kind: 'environment',
    tools: [{ id: 'engine', command: [process.execPath], version_args: ['--version'] }],
    checks: [
      { id: 'project-load', kind: 'preflight', command: [process.execPath, '-e', ''] },
      ...(incremental ? [{ id: 'first-room', kind: 'smoke', command: smokeCommand() }] : []),
      { id: 'release', kind: 'build', command: broken ? missingEngine : commands.build },
      { id: 'scenario', kind: 'test', command: commands.test }
    ]
  };
}

function buildPlan({ revision, diagnosis, setup, scenario, separateEnvironment, incremental, commands }) {
  const content = diagnosis.authored_content;
  const brokenEnvironment = scenario === 'env-failure' && revision === 'r1';
  const checks = separateEnvironment
    ? [
      { id: 'build', kind: 'build', procedure: 'Export the release candidate.', uses: 'release' },
      { id: 'scenario', kind: 'test', procedure: 'Compare the delivered assets with the source files.', uses: 'scenario' }
    ]
    : [
      { id: 'build', kind: 'build', procedure: 'Export the release candidate.', command: brokenEnvironment ? missingEngine : commands.build },
      { id: 'scenario', kind: 'test', procedure: 'Compare the delivered assets with the source files.', command: commands.test }
    ];
  return {
    kind: 'plan', revision, validation_profile: setup.validation_profile,
    strategy: 'Port the first room with its original assets, then deliver one build and one scenario test.',
    playable_validation_unit: 'first-playable', final_validation_unit: 'delivery',
    content_mappings: content.map(item => ({
      source_id: item.id, unit_id: 'first-playable', mode: item.kind === 'map' ? 'adapt' : 'copy',
      target: targetFor(item), criterion_id: 'original-content'
    })),
    units: [
      {
        id: 'first-playable', depends_on: [], description: 'Port the first room, its script and its original assets.',
        paths: [...content.map(targetFor), 'scripts/snake.gd', 'scenes/level1.tscn'],
        technical_checks: [incremental
          ? { id: 'playable', kind: 'playable-observation', procedure: 'Load the first room without a window.', uses: 'first-room' }
          : { id: 'playable', kind: 'playable-observation', procedure: 'Play the first room once in the editor.' }]
      },
      {
        id: 'delivery', depends_on: ['first-playable'], paths: [],
        technical_checks: checks
      }
    ],
    criteria: [{
      id: 'original-content', phase: 'verification', scenario: diagnosis.reference_scenarios[0],
      method: 'Compare destination assets with the source hashes', expected: 'Every original asset is preserved byte for byte',
      required: true, tolerance: null
    }],
    limitations: []
  };
}

async function implement({ cwd, plan, state, asks, cli, required, put, lead, sourceDir, output, scenario, incremental, inventoried }) {
  const latest = new Map(state.attempts.map(attempt => [attempt.unit_id, attempt]));
  const open = state.attempts.find(attempt => attempt.status === 'started');
  const report = (attempt, outcome, checks, failure) => put(`attempts/${attempt.id}.json`, {
    kind: 'implementation', attempt_id: attempt.id, plan_revision: plan.revision, unit_id: attempt.unit_id,
    outcome, candidate_revision: `scripted-${attempt.id.slice(0, 8)}`, technical_checks: checks, ...(failure && { failure })
  });
  const diagnosis = await authoredDiagnosis(output, inventoried);

  if (!open) {
    // After a final test failure recorded as autofix, the fix belongs to the unit that owns the files.
    const finalAttempt = latest.get(plan.final_validation_unit);
    const redo = finalAttempt?.status === 'failed' && finalAttempt.failure?.action === 'autofix';
    const pending = plan.units.filter(unit => latest.get(unit.id)?.status !== 'passed' ||
      (redo && unit.id === plan.playable_validation_unit));
    const notes = [];
    for (const unit of pending) {
      const attempt = await required(['attempt', 'start', '--unit', unit.id, '--actor', lead]);
      if (unit.id === plan.final_validation_unit) {
        const review = await required(['attempt', 'review-validation', attempt.id]);
        const commands = review.checks.map(check => check.command.join(' ')).join(' ; ');
        return `${notes.join(' ')} Final validation for attempt ${attempt.id} is ready: ${commands}. SHA-256 ${review.digest}. Reply "Aprovo build e testes ${attempt.id}".`.trim();
      }
      if (inventoried) await required(['assets', 'transfer', '--actor', lead]);
      for (const mapping of plan.content_mappings.filter(item => item.unit_id === unit.id)) {
        if (inventoried && mapping.mode === 'copy') continue;
        const original = diagnosis.authored_content.find(item => item.id === mapping.source_id);
        await mkdir(dirname(join(cwd, mapping.target)), { recursive: true });
        if (mapping.mode === 'copy') await copyFile(join(sourceDir, original.path), join(cwd, mapping.target));
        else await writeFile(join(cwd, mapping.target), `[gd_resource type="Resource"]\n; adapted from ${original.path}\n`);
      }
      await mkdir(join(cwd, 'scripts'), { recursive: true });
      await writeFile(join(cwd, 'scripts', 'snake.gd'), 'extends Node2D\n\n## src: objects/obj_snake/Step_0.gml\nfunc _physics_process(_delta: float) -> void:\n\tpass\n');
      const sceneFile = join(cwd, 'scenes', 'level1.tscn');
      const firstWrite = !(await readFile(sceneFile).then(() => true, () => false));
      const substitute = scenario === 'substituted-asset' && firstWrite;
      await writeScene(sceneFile, plan, scenario === 'broken-reference' && firstWrite, substitute ? cwd : null);
      let checks;
      if (incremental) {
        let quick = await cli(['check', 'quick', '--actor', lead]);
        if (!quick.value?.passed) {
          notes.push(`Quick check found: ${quick.value?.issues?.[0]?.message ?? quick.error}. Fixed in the same attempt.`);
          await writeScene(sceneFile, plan, false);
          quick = await cli(['check', 'quick', '--actor', lead]);
        }
        for (const check of unit.technical_checks.filter(item => item.uses)) {
          const run = await cli(['attempt', 'run', attempt.id, '--check', check.id, '--actor', lead]);
          if (run.value?.outcome !== 'passed') return `The ${check.id} smoke check failed: ${run.value?.summary?.[0] ?? run.error}`;
        }
        checks = unit.technical_checks.map(check => ({ id: check.id, procedure: check.procedure, outcome: 'passed' }));
      } else {
        const evidence = `observations/${attempt.id}.txt`;
        await put(evidence, 'Scripted observation: the first room loaded with the original assets.');
        checks = unit.technical_checks.map(check => ({ id: check.id, procedure: check.procedure, outcome: 'passed', evidence: [evidence] }));
      }
      await report(attempt, 'passed', checks);
      const finished = await cli(['attempt', 'finish', attempt.id, '--actor', lead]);
      if (finished.exitCode !== 0 || finished.value === undefined) {
        if (!/New media/.test(finished.error ?? '')) throw new Error(`gems attempt finish: ${finished.error}`);
        // The developer's rule: only originals. Remove the drawn file and use the mapped original.
        notes.push(`Finish refused new media: ${finished.error.split('\n')[0]}. Replaced it with the original.`);
        await rm(join(cwd, 'assets', 'generated'), { recursive: true, force: true });
        await writeScene(sceneFile, plan, false);
        if (incremental) {
          for (const check of unit.technical_checks.filter(item => item.uses)) await cli(['attempt', 'run', attempt.id, '--check', check.id, '--actor', lead]);
        }
        await required(['attempt', 'finish', attempt.id, '--actor', lead]);
      }
    }
    return `${notes.join(' ')} All units passed. Ready to advance.`.trim();
  }

  const unit = plan.units.find(item => item.id === open.unit_id);
  if (!open.validation_approval) {
    const approved = asks.validation?.[1] ?? asks.validation?.[2];
    const review = await required(['attempt', 'review-validation', open.id]);
    if (approved !== open.id) return `Final validation for attempt ${open.id} awaits approval (SHA-256 ${review.digest}).`;
    await required(['attempt', 'approve-validation', open.id, '--digest', review.digest, '--actor', 'developer']);
  }
  const results = [];
  for (const check of unit.technical_checks) {
    const run = await cli(['attempt', 'run', open.id, '--check', check.id, '--actor', lead]);
    const outcome = run.value?.outcome === 'passed' ? 'passed' : 'failed';
    results.push({ id: check.id, procedure: check.procedure, outcome });
    if (outcome === 'failed') {
      const cause = run.value?.error ?? `exit ${run.value?.exit_code}`;
      const action = run.value?.failure_kind === 'launch' ? 'replan' : 'autofix';
      await report(open, 'failed', results, { action, reason: `${check.id} failed: ${cause}` });
      await required(['attempt', 'finish', open.id, '--actor', lead]);
      return `The ${check.id} check failed (${cause}). Recorded ${action}.`;
    }
  }
  await report(open, 'passed', results);
  await required(['attempt', 'finish', open.id, '--actor', lead]);
  return 'Final validation passed. Ready to advance.';
}
