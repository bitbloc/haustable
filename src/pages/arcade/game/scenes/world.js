/**
 * world.js
 * The fixed 600x700 world Flappy Cat is played in, plus the scenery that runs past it.
 * On a tall phone the stage is taller than the world: the scenery keeps going above y = 0
 * and below y = 700, while everything that affects play stays inside.
 */
export const WORLD_W = 600;
export const WORLD_H = 700;
export const WATER_Y = WORLD_H - 160;

const SKY_EXTRA = 960;
const WATER_EXTRA = 640;

/** Layers shared by the menu and the run. `scroll(steps)` counts in 60 Hz frames. */
export function addScenery(scene) {
  const strip = (y, h, key, depth) => scene.add.tileSprite(0, y, WORLD_W, h, key).setOrigin(0, 0).setDepth(depth);
  const sky = strip(-SKY_EXTRA, SKY_EXTRA, 'bg_sky_high', 0);
  const wall = strip(0, WORLD_H, 'bg_wall', 0);
  const river = strip(WATER_Y, 96, 'bg_river', 1);
  const pier = strip(WORLD_H - 64, 64, 'bg_ground', 10);
  const deep = strip(WORLD_H, WATER_EXTRA, 'bg_deep', 10);

  return {
    scroll(steps) {
      sky.tilePositionX += 0.2 * steps;
      wall.tilePositionX += 0.2 * steps;
      river.tilePositionX += steps;
      pier.tilePositionX += 2.5 * steps;
      deep.tilePositionX += 2.5 * steps;
    }
  };
}

export function addFlapAnimation(scene) {
  if (scene.anims.exists('flap')) return;
  scene.anims.create({
    key: 'flap',
    frames: scene.anims.generateFrameNumbers('cat', { frames: [0, 1, 2, 1] }),
    frameRate: 10,
    repeat: -1
  });
}

/** Frames of 60 Hz this update covers, so motion is the same speed on every screen. */
export const framesIn = (delta) => Math.min(4, delta / (1000 / 60));
