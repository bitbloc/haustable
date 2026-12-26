import Phaser from 'phaser';
import { WORLD_W, addFlapAnimation, addScenery, framesIn } from './world';

/** The scene behind the start screen: the cat hovers above the river until play starts. */
export default class MenuScene extends Phaser.Scene {
  constructor() {
    super('MenuScene');
  }

  create() {
    this.scenery = addScenery(this);
    addFlapAnimation(this);
    this.cat = this.add.sprite(WORLD_W / 2, 0, 'cat').setDepth(5).setScale(2);
    this.cat.play('flap');
    this.elapsed = 0;
    this.place();
  }

  place() {
    const { view = 0, catY = 350 } = this.registry.get('menu') || {};
    this.cameras.main.setScroll(0, -view);
    const bob = this.registry.get('still') ? 0 : Math.sin(this.elapsed / 380) * 10;
    this.cat.y = catY + bob;
  }

  update(time, delta) {
    this.elapsed += delta;
    if (!this.registry.get('still')) this.scenery.scroll(framesIn(delta));
    this.place();
  }
}
