import { basename } from 'node:path';
import { sha256 } from '../shared/project-files.js';

/**
 * Classes of a failed build, test or environment check. Each class has one owner and one route:
 * - environment: the machine or the environment record (missing executable, templates, SDK, license);
 *   fixed with the environment record and `ge-ms env check`, never by replanning;
 * - import: assets or resources the engine could not load; fixed locally by the implementer;
 * - compile: syntax or type errors; fixed locally by the implementer;
 * - test: the scenario ran and failed an assertion; autofix, or replanning when the approach is wrong;
 * - unknown: no known signature; the implementer decides.
 */
const failureClasses = ['environment', 'import', 'compile', 'test', 'unknown'];

const launchCodes = new Set(['ENOENT', 'EINVAL', 'EPERM', 'EACCES', 'ENOEXEC', 'E2BIG', 'EISDIR', 'ENOTDIR']);

/**
 * Signatures any engine or toolchain can print. Each engine adapter adds the messages of its own editor,
 * importer and build tools (`failureSignatures`), which are matched first within each class.
 */
const signatures = [
  // "Runtime error: node Player missing" is the game failing, not a missing runtime.
  ['environment', /\b(?:sdk|ndk|jdk|toolchain|runtime(?! *(?:error|exception|assert|check))|build tools?)\b.{0,40}\b(?:not found|missing|not installed|could not be found)/i],
  ['environment', /\blicen[cs]e\b.{0,40}\b(?:not found|invalid|expired|required|missing|not active)|no valid (?:[\w-]+ ){0,3}licen[cs]e/i],
  ['environment', /is not recognized as an internal or external command|: command not found|cannot find the path specified/i],
  ['environment', /(?:could ?n[o']t|unable to|failed to) (?:find|locate) (?:the )?(?:editor|engine|executable)/i],
  ['import', /missing dependenc(?:y|ies)|failed to import|import failed/i],
  ['compile', /parse error|script error|syntax ?error|error CS\d{4}|error C\d{4}|\bLNK\d{4}\b|compilation failed|compile errors?|unexpected token|undeclared identifier|unknown identifier|identifier .* not declared|cannot find symbol/i],
  ['test', /assertion (?:failed|error)|assert(?:ion)?error|tests? failed|\bfailed tests?\b|expected .{1,80} (?:but|got|to (?:be|equal))/i]
];

const normalize = line => line.toLowerCase()
  .replace(/[a-z]:[\\/][^\s:'"]+|(?:\/[^\s:'"/]+){2,}/g, '<path>')
  .replace(/\b[0-9a-f]{8,}\b/g, '<hex>')
  .replace(/\d+/g, '#')
  .replace(/\s+/g, ' ')
  .trim();

const signatureOf = (failureClass, line) => sha256(`${failureClass}:${normalize(line)}`).slice(0, 16);

/** Lines of the process output, without the JSON headers GE-MS writes around it. */
export function outputLines(log) {
  return log.split(/\r?\n/).filter(line => line.trim() && !/^\{".*\}$/.test(line.trim()));
}

/**
 * Classify a failed run from its launch error or its output. Returns the class, a stable signature for
 * loop detection and a short summary, so agents read at most a few lines instead of the raw log.
 */
export function classifyFailure(run, log = '', executable = '', engineSignatures = []) {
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
  // Class order decides first (a machine problem outranks the errors it causes); engine messages come first within a class.
  const ordered = failureClasses.flatMap(name => [...engineSignatures, ...signatures].filter(([failureClass]) => failureClass === name));
  for (const [failureClass, pattern] of ordered) {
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
