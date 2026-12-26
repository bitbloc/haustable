/** Flappy Cat art as plain canvases, for use outside Phaser (lobby preview, how-to rows). */
import { buildFlappyArt, ART_SCALE } from './flappyArt';

let cache = null;

export function getFlappySprites() {
  if (!cache) {
    cache = {};
    Object.entries(buildFlappyArt()).forEach(([key, pix]) => {
      cache[key] = pix.toCanvas(ART_SCALE);
    });
  }
  return cache;
}
