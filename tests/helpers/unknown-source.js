import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** A source in an engine GEMS has no adapter for: Lua in .script files, text scenes, an atlas and a tile map. */
export const unknownSource = {
  'game.project': '[bootstrap]\nmain_collection = /main/main.collectionc\n',
  'main/main.collection': 'name: "main"\ninstances {\n  id: "player"\n  prototype: "/player/player.go"\n}\n',
  'player/player.go': 'components {\n  id: "script"\n  component: "/player/player.script"\n}\nsprite: "/assets/hero.atlas"\n',
  'player/player.script': 'local helpers = require("lib/helpers")\n\nfunction init(self)\n  self.speed = 4\nend\n\nfunction update(self, dt)\nend\n',
  'player/lib/helpers.lua': 'local M = {}\nfunction M.clamp(v)\n  return v\nend\nreturn M\n',
  'assets/hero.atlas': 'images {\n  image: "/assets/hero_0.png"\n}\nimages {\n  image: "/assets/hero_1.png"\n}\n',
  'assets/hero_0.png': 'png-0',
  'assets/hero_1.png': 'png-1',
  'assets/jump.ogg': 'ogg',
  'levels/level1.tilemap': 'tile_set: "/assets/hero.atlas"\n',
  'build/default/cache.bin': 'generated'
};

export const unknownDescription = {
  kind: 'source-description',
  engine: 'lua-engine-1',
  languages: [{ extensions: ['.script', '.lua'], language: 'lua' }],
  content: [{ pattern: '**/*.tilemap', kind: 'map' }, { pattern: '**/*.atlas', kind: 'animation' }],
  references: [
    { files: '**/*.{collection,go,atlas,tilemap}', pattern: '"(/[^"]+)"' },
    { files: '**/*.script', pattern: 'require\\("([^"]+)"\\)', base: 'file' }
  ],
  generated: ['build'],
  notes: 'Read game.project, main.collection, player.go and the atlas.'
};

const java = 'src/main/java/com/example/dodge';
const resources = 'src/main/resources';

/** A game without an engine: Java with a Swing window and its own loop, resources on the classpath (Maven layout). */
export const javaSource = {
  'pom.xml': '<project><artifactId>dodge</artifactId></project>\n',
  [`${java}/Game.java`]: `package com.example.dodge;

import java.awt.Graphics;
import javax.swing.JFrame;
import javax.swing.JPanel;

public class Game extends JPanel implements Runnable {
    private final Player player = new Player(160, 200);
    private final Level level = Level.load("/levels/level1.txt");

    public static void main(String[] args) {
        JFrame frame = new JFrame("Dodge");
        frame.add(new Game());
        frame.setVisible(true);
    }

    @Override
    public void run() {
        while (true) {
            update(1.0 / 60);
            repaint();
        }
    }

    void update(double dt) {
        player.update(dt);
        if (level.hits(player)) {
            Assets.play("/sounds/hit.wav");
        }
    }

    @Override
    protected void paintComponent(Graphics g) {
        level.draw(g);
        player.draw(g);
    }
}
`,
  [`${java}/Player.java`]: `package com.example.dodge;

import java.awt.Graphics;
import java.awt.image.BufferedImage;

public class Player {
    private static final BufferedImage SPRITE = Assets.image("/sprites/hero.png");
    int x;
    int y;

    public Player(int x, int y) {
        this.x = x;
        this.y = y;
    }

    public void update(double dt) {
        if (Keys.left()) {
            x -= 4;
        }
    }

    public void draw(Graphics g) {
        g.drawImage(SPRITE, x, y, null);
    }
}
`,
  // The frame path is built at run time: no pattern can find it, so the scan reports both frames as unused.
  [`${java}/Coin.java`]: `package com.example.dodge;

import java.awt.image.BufferedImage;

public class Coin {
    private int frame;

    public BufferedImage sprite() {
        return Assets.image("/sprites/coin_" + frame + ".png");
    }
}
`,
  [`${resources}/sprites/hero.png`]: 'png-hero',
  [`${resources}/sprites/coin_0.png`]: 'png-coin-0',
  [`${resources}/sprites/coin_1.png`]: 'png-coin-1',
  [`${resources}/sounds/hit.wav`]: 'wav-hit',
  [`${resources}/levels/level1.txt`]: '#....#\n#.P..#\n######\n',
  'target/classes/sprites/hero.png': 'png-hero',
  'target/classes/com/example/dodge/Game.class': 'bytecode'
};

export const javaDescription = {
  kind: 'source-description',
  engine: 'java-awt',
  languages: [{ extensions: ['.java'], language: 'java' }],
  content: [{ pattern: `${resources}/levels/*.txt`, kind: 'map' }],
  references: [{ files: '**/*.java', pattern: '"(/[^"]+\\.\\w+)"', base: [resources] }],
  generated: ['target'],
  notes: 'No engine: a Swing window with its own loop in Game.run. Read Game, Player and Coin; resources load from the classpath.'
};

export async function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}
