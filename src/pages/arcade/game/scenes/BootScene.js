import Phaser from 'phaser';
import { generateGameTextures } from '../utils/TextureGenerator';

const SOUNDS = ['jump', 'point', 'hit', 'gameover', 'bgm'];

/** Draws the textures, shows the menu at once, then loads sound while the player reads it. */
export default class BootScene extends Phaser.Scene {
  constructor() {
    super('BootScene');
  }

  create() {
    generateGameTextures(this);
    this.scene.launch('MenuScene');
    this.game.events.emit('arcade:ready');

    SOUNDS.forEach((key) => this.load.audio(key, `/arcade/audio/${key}.wav`));
    this.load.once('complete', () => this.game.events.emit('arcade:sounds'));
    this.load.start();
  }
}
