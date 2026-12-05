import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { coverageReport, destinationAnnotations, sourceSymbols } from '../../src/gems/coverage.js';
import { withSandbox } from '../helpers/sandbox.js';

async function files(root, entries) {
  for (const [name, content] of Object.entries(entries)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
}

test('lists source functions and events and matches src: annotations in the destination', async () => {
  await withSandbox(async ({ path }) => {
    const source = join(path, 'source');
    const destination = join(path, 'destination');
    await files(source, {
      'objects/obj_snake/Step_0.gml': 'x += 1;',
      'objects/obj_snake/Create_0.gml': 'dir = 0;',
      'scripts/scr_grid/scr_grid.gml': 'function grid_cell(x, y) { return 0; }\nfunction grid_free(c) { return true; }\n',
      'player.gd': 'extends Node\nfunc _ready() -> void:\n\tpass\nstatic func make() -> void:\n\tpass\n',
      'Game.cs': 'public class Game {\n  public void Start() { if (true) {} }\n  private static int Score(int a) { return a; }\n}\n',
      'Snake.cpp': 'void ASnake::Tick(float Delta)\n{\n}\n'
    });
    const symbols = await sourceSymbols(source, [
      'objects/obj_snake/Step_0.gml', 'objects/obj_snake/Create_0.gml', 'scripts/scr_grid/scr_grid.gml', 'player.gd', 'Game.cs', 'Snake.cpp', 'Snake.h'
    ]);
    assert.deepEqual(symbols.map(item => item.symbol ? `${item.file}:${item.symbol}` : item.file), [
      'objects/obj_snake/Step_0.gml', 'objects/obj_snake/Create_0.gml',
      'scripts/scr_grid/scr_grid.gml:grid_cell', 'scripts/scr_grid/scr_grid.gml:grid_free',
      'player.gd:_ready', 'player.gd:make', 'Game.cs:Start', 'Game.cs:Score', 'Snake.cpp:ASnake::Tick'
    ]);

    await files(destination, {
      'scripts/snake.gd': '## src: objects/obj_snake/Step_0.gml\nfunc _physics_process(_d: float) -> void:\n\tpass\n## src: scripts/scr_grid/scr_grid.gml:grid_cell\n',
      'scripts/game.cs': '// src: Game.cs\n',
      '_gems-output/notes.gd': '## src: player.gd\n'
    });
    const annotations = await destinationAnnotations(destination, '_gems-output');
    const report = coverageReport(symbols, annotations);
    assert.deepEqual([report.source_symbols, report.covered, report.annotated_destination_files], [9, 4, 2]);
    assert.deepEqual(report.uncovered, [
      'objects/obj_snake/Create_0.gml', 'scripts/scr_grid/scr_grid.gml:grid_free', 'player.gd:_ready', 'player.gd:make', 'Snake.cpp:ASnake::Tick'
    ]);
  }, 'gems-coverage');
});
