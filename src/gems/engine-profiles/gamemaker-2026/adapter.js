import { join } from 'node:path';
import { addReference, listFiles, missingReferences, readText } from '../../project-files.js';
import { objectEvents, parseLenientJson, registerProject, resourceFolders } from './project-records.js';

/** `objects/<object>/<Event>_<n>.gml`: the file is the event handler. */
const eventScript = /^objects\/[^/]+\/[A-Za-z]+_[^/]+\.gml$/i;

export default {
  id: 'gamemaker-2026',
  name: 'GameMaker 2026',

  detect: ({ rootFiles }) => rootFiles.some(file => file.endsWith('.yyp')),

  // GameMaker builds into temporary folders outside the project.
  generatedFolders: [],

  gitignore: [
    '# GameMaker local Asset Browser order and project exports',
    '/*.resource_order',
    '/*.yyz'
  ],

  /** Messages of Igor, the GameMaker command-line builder. */
  failureSignatures: [
    ['environment', /(?:could ?n[o']t|unable to|failed to) (?:find|locate) (?:the )?igor/i],
    ['import', /cannot open file .*\.yyp?\b/i]
  ],

  /** Rooms, sequences and sprites with more than one frame are authored content; media is detected by extension. */
  async contentKind(file, read) {
    if (!file.endsWith('.yy')) return null;
    const [folder, name, own] = file.split('/');
    if (own !== `${name}.yy`) return null;
    if (folder === 'rooms') return 'map';
    if (folder === 'sequences') return 'animation';
    if (folder === 'sprites') {
      try {
        return (parseLenientJson(await read(file)).frames?.length ?? 0) > 1 ? 'animation' : null;
      } catch {
        return null;
      }
    }
    return null;
  },

  /** Records point to resources with `"path"`; a resource record owns the files in its folder (frames, sounds). */
  async references(files, read) {
    const graph = new Map();
    for (const file of files.filter(item => /\.yyp?$/i.test(item))) {
      for (const match of (await read(file)).matchAll(/"path"\s*:\s*"([^"]+)"/g)) addReference(graph, file, match[1]);
      const [folder, name, own] = file.split('/');
      if (own === `${name}.yy`) {
        for (const member of files.filter(item => item.startsWith(`${folder}/${name}/`) && item !== file)) addReference(graph, file, member);
      }
    }
    return graph;
  },

  /**
   * What the IDE would reject or silently ignore: records that do not parse, paths to missing records,
   * event files missing from the object's eventList (and the reverse) and resources missing from the .yyp.
   */
  async staticChecks(root, files) {
    const issues = [];
    for (const file of files.filter(item => /\.yyp?$/i.test(item))) {
      const text = await readText(join(root, file));
      if (text === null) continue;
      try {
        parseLenientJson(text);
      } catch (error) {
        issues.push({ file, severity: 'error', rule: 'gamemaker-parse', message: `Not a valid GameMaker record: ${error.message}` });
        continue;
      }
      issues.push(...await missingReferences(root, file, text, /"path"\s*:\s*"([^"]+\.yy)"/g, value => value, 'gamemaker-resource-path'));
    }
    const objects = new Set(files.map(file => /^objects\/([^/]+)\//.exec(file)?.[1]).filter(Boolean));
    for (const name of objects) {
      const events = await objectEvents(root, name);
      if (!events || events.parseError) continue;
      for (const file of events.unregistered) {
        issues.push({
          file: `objects/${name}/${file}`, severity: 'error', rule: 'gamemaker-event-unregistered',
          message: 'Event file is not in the object\'s eventList, so GameMaker ignores it. Run gems project register.'
        });
      }
      for (const file of events.missing) {
        issues.push({ file: `objects/${name}/${name}.yy`, severity: 'error', rule: 'gamemaker-event-missing', message: `eventList names ${file}, which does not exist.` });
      }
    }
    const touched = files.some(file => /\.yyp?$/i.test(file));
    const projects = touched ? await listFiles(root, root, name => name.endsWith('.yyp'), new Set(['.git', '_gems', ...resourceFolders])) : [];
    for (const project of projects.filter(path => !path.includes('/'))) {
      let registered;
      try {
        registered = new Set(parseLenientJson(await readText(join(root, project))).resources?.map(resource => resource.id?.path).filter(Boolean));
      } catch {
        continue;
      }
      for (const folder of resourceFolders) {
        for (const record of await listFiles(root, join(root, folder), name => name.endsWith('.yy'))) {
          const [, name, own] = record.split('/');
          if (own === `${name}.yy` && !registered.has(record)) {
            issues.push({ file: record, severity: 'error', rule: 'gamemaker-registration', message: `Resource is not registered in ${project}.` });
          }
        }
      }
    }
    return issues;
  },

  /** GameMaker keeps a project registry: new resources go into the .yyp and new event files into the eventList. */
  register: registerProject,

  eventScript: file => eventScript.test(file)
};
