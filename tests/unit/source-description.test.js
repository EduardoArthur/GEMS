import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanSource } from '../../src/ge-ms/content/content.js';
import { sourceSymbols } from '../../src/ge-ms/content/coverage.js';
import { languages } from '../../src/ge-ms/content/languages.js';
import { globToRegExp } from '../../src/ge-ms/shared/project-files.js';
import { describedAdapter } from '../../src/ge-ms/content/source-description.js';
import { withSandbox, writeFiles } from '../helpers/sandbox.js';
import { javaDescription, javaSource, unknownDescription, unknownSource } from '../helpers/unknown-source.js';

test('turns globs into anchored, case-insensitive path patterns', () => {
  assert.ok(globToRegExp('**/*.tilemap').test('levels/a/level1.tilemap'));
  assert.ok(globToRegExp('**/*.tilemap').test('level1.TILEMAP'));
  assert.ok(!globToRegExp('*.go').test('player/player.go'));
  assert.ok(globToRegExp('**/*.{go,collection}').test('main/main.collection'));
  assert.ok(!globToRegExp('**/*.{go,collection}').test('main/main.collectionc'));
  assert.ok(globToRegExp('assets/hero_?.png').test('assets/hero_1.png'));
  assert.ok(!globToRegExp('assets/*.png').test('assets/sub/hero.png'));
});

test('scans an undescribed engine through its declared languages, content and references', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(path, unknownSource);
    const adapter = describedAdapter(unknownDescription);
    const inventory = await scanSource(path, 'lua-engine-1', adapter);
    assert.deepEqual(inventory.scripts.sort(), ['player/lib/helpers.lua', 'player/player.script']);
    const byPath = Object.fromEntries(inventory.authored_content.map(item => [item.path, item]));
    assert.deepEqual(Object.keys(byPath).sort(), ['assets/hero.atlas', 'assets/hero_0.png', 'assets/hero_1.png', 'assets/jump.ogg', 'levels/level1.tilemap']);
    assert.deepEqual([byPath['levels/level1.tilemap'].kind, byPath['assets/hero.atlas'].kind], ['map', 'animation']);
    // The atlas uses both frames; the game object and the tile map use the atlas; nothing references the sound.
    assert.deepEqual([byPath['assets/hero_0.png'].used, byPath['assets/hero.atlas'].used, byPath['assets/jump.ogg'].used], [true, true, false]);
    assert.ok(!Object.keys(inventory.files).some(file => file.startsWith('build/')));

    const symbols = await sourceSymbols(path, inventory.scripts, adapter);
    assert.deepEqual(symbols.map(item => `${item.file}:${item.symbol}`).sort(), [
      'player/lib/helpers.lua:clamp', 'player/player.script:init', 'player/player.script:update'
    ]);
    // Without the description, the same source yields media only, and only the scripts with a registered extension.
    const bare = await scanSource(path, 'lua-engine-1');
    assert.deepEqual([bare.scripts, bare.authored_content.length], [['player/lib/helpers.lua'], 3]);
  }, 'ge-ms-described-source');
});

test('reads Java methods and constructors, not calls, control statements or abstract methods', () => {
  const java = languages.find(language => language.id === 'java');
  const text = [
    'public class Player extends Entity implements KeyListener {',
    '    public Player(int x, int y) { super(x, y); }',
    '    Player() { this(0, 0); }',
    '    @Override',
    '    public void update(double dt) {',
    '        if (left) { x -= 1; } else if (right) { x += 1; }',
    '        for (int i = 0; i < 3; i++) { tick(i); }',
    '        synchronized (this) { count++; }',
    '        try { jump(); } catch (Exception error) { log(error); }',
    '        Runnable later = new Runnable() {',
    '            public void run() { reset(); }',
    '        };',
    '        new Thread(() -> {',
    '            reset();',
    '        }).start();',
    '    }',
    '    @Override public void keyPressed(KeyEvent e) { handle(e); }',
    '    protected abstract void draw(Graphics2D g);',
    '    public <T> List<T> all(Class<T> type)',
    '    {',
    '        return null;',
    '    }',
    '    private Map<String, List<Integer>> scores(int[] values,',
    '                                              String... names) throws IOException {',
    '        return null;',
    '    }',
    '    static int[] grid() { return new int[0]; }',
    '}',
    'record Point(int x, int y) {}'
  ].join('\n');
  assert.deepEqual([...text.matchAll(java.declaration)].map(match => match[1]),
    ['Player', 'Player', 'update', 'run', 'keyPressed', 'all', 'scores', 'grid']);
});

test('resolves classpath references from resource folders and leaves run-time paths unresolved', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(path, javaSource);
    const adapter = describedAdapter(javaDescription);
    const inventory = await scanSource(path, 'java-awt', adapter);
    const java = 'src/main/java/com/example/dodge';
    assert.deepEqual(inventory.scripts.sort(), [`${java}/Coin.java`, `${java}/Game.java`, `${java}/Player.java`]);
    const used = Object.fromEntries(inventory.authored_content.map(item => [item.path.replace('src/main/resources/', ''), [item.kind, item.used]]));
    assert.deepEqual(used, {
      'levels/level1.txt': ['map', true], 'sounds/hit.wav': ['asset', true], 'sprites/hero.png': ['asset', true],
      // Coin builds its frame path at run time, which no static pattern can follow.
      'sprites/coin_0.png': ['asset', false], 'sprites/coin_1.png': ['asset', false]
    });
    assert.ok(!Object.keys(inventory.files).some(file => file.startsWith('target/')));
    const symbols = await sourceSymbols(path, inventory.scripts, adapter);
    assert.deepEqual(symbols.map(item => `${item.file.replace(`${java}/`, '')}:${item.symbol}`).sort(), [
      'Coin.java:sprite', 'Game.java:main', 'Game.java:paintComponent', 'Game.java:run', 'Game.java:update',
      'Player.java:Player', 'Player.java:draw', 'Player.java:update'
    ]);

    // From the source root, the same classpath paths name files that do not exist.
    const rooted = { ...javaDescription, references: [{ ...javaDescription.references[0], base: 'root' }] };
    const fromRoot = await scanSource(path, 'java-awt', describedAdapter(rooted));
    assert.equal(fromRoot.totals.unused, 5);
  }, 'ge-ms-java-source');
});

test('explains which field of a description is unusable', () => {
  const describe = changes => () => describedAdapter({ ...unknownDescription, ...changes });
  assert.throws(describe({ languages: [{ extensions: ['.x'], language: 'cobol' }] }), /languages\[0\] names unknown language "cobol"/);
  assert.throws(describe({ languages: [{ extensions: ['.x'], declaration: 'function (' }] }), /languages\[0\]\.declaration is not a valid regular expression/);
  assert.throws(describe({ languages: [{ extensions: ['.x'], declaration: 'function \\w+' }] }), /needs a capture group for the function name/);
  assert.throws(describe({ references: [{ files: '**/*.go', pattern: '"/[^"]+"' }] }), /references\[0\]\.pattern needs a capture group/);
  for (const folder of ['../shared', '/opt/resources', 'C:/resources']) {
    assert.throws(describe({ references: [{ files: '**/*.go', pattern: '"(/[^"]+)"', base: ['assets', folder] }] }),
      /references\[0\]\.base folder ".+" must be relative to the source root/);
  }
});
