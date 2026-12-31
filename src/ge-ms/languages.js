/**
 * Scripting languages GE-MS reads in a source project. A language is not an engine: C# serves Unity and
 * Godot, C++ serves Unreal and others. Each entry gives the source extensions, the header extensions
 * (inventoried, but not counted as symbols), and the pattern of a function declaration; a capture group
 * per name part (`Class::Method` uses two). Add an entry to support another language in `ge-ms source scan`
 * and `ge-ms check coverage`; engine-specific rules, such as GameMaker event files, stay in the adapter.
 */
export const languages = [
  { id: 'gml', extensions: ['.gml'], declaration: /\bfunction\s+([A-Za-z_]\w*)\s*\(/g },
  { id: 'gdscript', extensions: ['.gd'], declaration: /^\s*(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(/gm },
  {
    id: 'csharp', extensions: ['.cs'],
    declaration: /^\s*(?:(?:public|private|protected|internal|static|virtual|override|async|sealed|abstract|new|extern|unsafe)\s+)+[\w<>[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\(/gm
  },
  { id: 'cpp', extensions: ['.cpp'], headers: ['.h', '.hpp'], declaration: /^[\w:<>*&\s]+?\b([A-Za-z_]\w*)::([A-Za-z_~]\w*)\s*\(/gm },
  {
    // A method or constructor with a body: optional annotations, modifiers, type parameters and return type, then
    // the parameters and `{`. Calls end with `;`, abstract methods have no body, and control statements are excluded.
    id: 'java', extensions: ['.java'],
    declaration: /^[ \t]*(?:@[\w.]+(?:\([^)]*\))?\s+)*(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>]+>\s+)?(?:(?!(?:new|return|else|throw|record)\b)[\w.$]+(?:<[^()]*?>)?(?:\[\])*\s+)?(?!(?:if|for|while|switch|catch|synchronized)\b)([A-Za-z_$][\w$]*)\s*\([^;{]*\)\s*(?:throws\s+[\w.,\s]+?)?\s*\{/gm
  },
  { id: 'javascript', extensions: ['.js', '.ts'], declaration: /\bfunction\s+([A-Za-z_]\w*)\s*\(/g },
  { id: 'lua', extensions: ['.lua'], declaration: /\bfunction\s+(?:[\w.]+[.:])?([A-Za-z_]\w*)\s*\(/g },
  { id: 'python', extensions: ['.py'], declaration: /^\s*def\s+([A-Za-z_]\w*)\s*\(/gm }
];

export const extensionOf = file => /\.[^./\\]+$/.exec(file)?.[0].toLowerCase() ?? '';

/** The language of a source file, or null. Headers have none: they declare, they do not implement. */
export function languageOf(file) {
  const extension = extensionOf(file);
  return languages.find(language => language.extensions.includes(extension)) ?? null;
}

/** True for any file a language owns, sources and headers. */
export function isScript(file) {
  const extension = extensionOf(file);
  return languages.some(language => language.extensions.includes(extension) || language.headers?.includes(extension));
}
