import Phaser from 'phaser';
import BootScene from './scenes/BootScene';
import MenuScene from './scenes/MenuScene';
import PlayScene from './scenes/PlayScene';
import { WORLD_W } from './scenes/world';
import { PAL } from './utils/flappyArt';

/**
 * Phaser only draws the world. Menus, score, keys and taps belong to the React screens,
 * which size the canvas and talk to the scenes through game events.
 */
export const getGameConfig = (parent, stageH) => ({
  type: Phaser.AUTO,
  parent,
  width: WORLD_W,
  height: stageH,
  backgroundColor: PAL.sky[0],
  pixelArt: true,
  antialias: false,
  banner: false,
  scale: { mode: Phaser.Scale.NONE },
  input: { keyboard: false, mouse: false, touch: false, gamepad: false },
  physics: { default: 'arcade', arcade: { gravity: { y: 0 }, debug: false } },
  scene: [BootScene, MenuScene, PlayScene]
});
