import { createHash } from 'node:crypto';
import { basename } from 'node:path';

/**
 * Classes of a failed build, test or environment check. Each class has one owner and one route:
 * - environment: the machine or the environment record (missing executable, templates, SDK, license);
 *   fixed with the environment record and `gems env check`, never by replanning;
 * - import: assets or resources the engine could not load; fixed locally by the implementer;
 * - compile: syntax or type errors; fixed locally by the implementer;
 * - test: the scenario ran and failed an assertion; autofix, or replanning when the approach is wrong;
 * - unknown: no known signature; the implementer decides.
 */
export const failureClasses = ['environment', 'import', 'compile', 'test', 'unknown'];

const launchCodes = new Set(['ENOENT', 'EINVAL', 'EPERM', 'EACCES', 'ENOEXEC', 'E2BIG', 'EISDIR', 'ENOTDIR']);

const signatures = [
  ['environment', /no export template|export templates? (?:are |is )?(?:missing|not (?:found|installed))|export template .*not found/i],
  ['environment', /\b(?:sdk|ndk|jdk|toolchain|runtime|build tools?)\b.{0,40}\b(?:not found|missing|not installed|could not be found)/i],
  ['environment', /\blicen[cs]e\b.{0,40}\b(?:not found|invalid|expired|required|missing|not active)|no valid (?:[\w-]+ ){0,3}licen[cs]e/i],
  ['environment', /is not recognized as an internal or external command|: command not found|cannot find the path specified/i],
  ['environment', /(?:could ?n[o']t|unable to|failed to) (?:find|locate) (?:the )?(?:editor|engine|executable|unity|godot|unreal|igor)/i],
  // Unity: another editor holds the project, or the platform module is not installed.
  ['environment', /cannot open the same project|build target (?:was |is )?unsupported/i],
  // Unreal: no C++ toolchain, the editor holds the modules, or the editor target was never built.
  ['environment', /valid installation of visual studio|visual studio .{0,40}(?:not found|not installed|must be installed)|cannot be compiled while the engine is running|modules are missing or built with a different engine version/i],
  ['import', /failed loading resource|resource file not found|cannot open file .*\.(?:tscn|tres|res|import|uasset|umap|prefab|unity|yy)\b|missing dependenc(?:y|ies)|failed to import|import failed|broken text pptr|referenced script .{0,80}is missing|failed to load '\/game\//i],
  ['compile', /parse error|script error|syntax ?error|error CS\d{4}|error C\d{4}|\bLNK\d{4}\b|compilation failed|compile errors?|unexpected token|undeclared identifier|unknown identifier|identifier .* not declared|cannot find symbol|could ?n[o']t find parent type/i],
  ['test', /assertion (?:failed|error)|assert(?:ion)?error|tests? failed|\bfailed tests?\b|expected .{1,80} (?:but|got|to (?:be|equal))/i]
];

const normalize = line => line.toLowerCase()
  .replace(/[a-z]:[\\/][^\s:'"]+|(?:\/[^\s:'"/]+){2,}/g, '<path>')
  .replace(/\b[0-9a-f]{8,}\b/g, '<hex>')
  .replace(/\d+/g, '#')
  .replace(/\s+/g, ' ')
  .trim();

const signatureOf = (failureClass, line) =>
  createHash('sha256').update(`${failureClass}:${normalize(line)}`).digest('hex').slice(0, 16);

/** Lines of the process output, without the JSON headers GEMS writes around it. */
export function outputLines(log) {
  return log.split(/\r?\n/).filter(line => line.trim() && !/^\{".*\}$/.test(line.trim()));
}

/**
 * Classify a failed run from its launch error or its output. Returns the class, a stable signature for
 * loop detection and a short summary, so agents read at most a few lines instead of the raw log.
 */
export function classifyFailure(run, log = '', executable = '') {
  if (run.error_code && launchCodes.has(run.error_code)) {
    const reason = run.error_code === 'EINVAL'
      ? `Could not launch ${executable || 'the executable'} (EINVAL). Check the path; scripts need an interpreter or a .cmd/.bat file.`
      : `Could not launch ${executable || 'the executable'} (${run.error_code}).`;
    return {
      failure_class: 'environment',
      signature: signatureOf('environment', `launch ${run.error_code} ${basename(executable)}`),
      summary: [reason, run.error].filter(Boolean)
    };
  }
  const lines = outputLines(log);
  for (const [failureClass, pattern] of signatures) {
    const matches = lines.filter(line => pattern.test(line));
    if (matches.length) {
      return {
        failure_class: failureClass,
        signature: signatureOf(failureClass, matches[0]),
        summary: [...new Set(matches)].slice(0, 10).map(line => line.trim().slice(0, 300))
      };
    }
  }
  const tail = lines.slice(-8).map(line => line.trim().slice(0, 300));
  return {
    failure_class: 'unknown',
    signature: signatureOf('unknown', tail.at(-1) ?? `exit ${run.exit_code}`),
    summary: tail.length ? tail : [`Exited with ${run.exit_code}.`]
  };
}

/** Signature for a failure reported without a recorded run, such as a static check. */
export function reasonSignature(reason) {
  return signatureOf('reported', reason ?? '');
}
