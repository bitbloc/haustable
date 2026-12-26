import Phaser from 'phaser';
import { pixelSound, getArcadeRank } from '../utils/pixelSoundEngine';
import { WORLD_H, WORLD_W, WATER_Y, addFlapAnimation, addScenery, framesIn } from './world';

const POPUP_STYLE = {
  fontFamily: '"Pixelify Sans", monospace',
  fontSize: '30px',
  fontStyle: 'bold',
  color: '#F6F2EA',
  stroke: '#1A1A1A',
  strokeThickness: 6
};

// How far and how fast pods sway once they start moving, fixed when each one appears
function swayFor(score) {
  const past = Math.max(0, score - 15);
  return { moving: score >= 15, frequency: 0.0025 + past * 0.00015, amplitude: Math.min(65, 30 + past * 1.5) };
}

export default class PlayScene extends Phaser.Scene {
  constructor() {
    super('PlayScene');
  }

  init() {
    this.clock = 0; // run time in ms; stands still while paused
    this.score = 0;
    this.isGameOver = false;
    this.baseSpeed = -230;
    this.speedMultiplier = 1.0;
    this.currentRankTier = 'C';
    
    // Pipe tracking array for 100% reliable scoring
    this.pipePairs = [];

    // Dash & Invincibility State
    this.isDashing = false;
    this.isInvincible = false;
    this.dashTimer = null;
    
    // Custom particle storage
    this.flameParticles = [];
    this.fxParticles = [];
  }

  /** Plays a sample once it has loaded; the synth covers for it until then. */
  sample(key, volume) {
    if (pixelSound.isSoundEnabled() && this.cache.audio.exists(key)) this.sound.play(key, { volume });
  }

  create() {
    this.scenery = addScenery(this);
    this.cameras.main.setScroll(0, -(this.registry.get('menu')?.view ?? this.registry.get('view') ?? 0));

    // 4. Create Player (Cat - scaled up)
    this.player = this.physics.add.sprite(100, WORLD_H / 2, 'cat');
    this.player.setOrigin(0.5);
    this.player.setDepth(5);
    this.player.body.setGravityY(920); // gentle responsive gravity
    this.player.body.setCollideWorldBounds(false); // We handle boundary check manually
    
    // Forgiving capsule hitbox (prevents annoying edge clippings)
    this.player.body.setSize(22, 18);
    this.player.body.setOffset(13, 15);

    addFlapAnimation(this);
    this.player.play('flap');

    // 5. Obstacles (Satow Pods) Group
    this.satowGroup = this.physics.add.group();
    
    // Add collision between player and obstacles (disable physical resolution when dashing/invincible)
    this.physics.add.collider(
      this.player,
      this.satowGroup,
      this.hitObstacle,
      () => { return !this.isDashing && !this.isInvincible; },
      this
    );

    // Satow Bean Group & overlap handler
    this.beanGroup = this.physics.add.group();
    this.physics.add.overlap(this.player, this.beanGroup, this.collectBean, null, this);

    // Overlap handlers for dash effects when passing through obstacles/knives
    this.physics.add.overlap(this.player, this.satowGroup, this.dashOverlapObstacle, null, this);

    // 6. Timer to Spawn Obstacles
    this.spawnTimer = this.time.addEvent({
      delay: 1800,
      callback: this.spawnSatow,
      callbackScope: this,
      loop: true
    });

    // Spawn first obstacle immediately after short delay
    this.time.delayedCall(500, this.spawnSatow, [], this);

    // 7. Kitchen Knives Group & Hazard loop
    this.knifeGroup = this.physics.add.group();
    this.physics.add.collider(
      this.player,
      this.knifeGroup,
      this.hitObstacle,
      () => { return !this.isDashing && !this.isInvincible; },
      this
    );
    this.physics.add.overlap(this.player, this.knifeGroup, this.dashOverlapKnife, null, this);
    
    this.knifeTimer = this.time.addEvent({
      delay: 2800, // Check every 2.8 seconds
      callback: this.triggerKnifeHazard,
      callbackScope: this,
      loop: true
    });

    // 8. Score Sensors Group (Single overlap listener to prevent memory leak)
    this.scoreSensors = this.physics.add.group();
    this.physics.add.overlap(this.player, this.scoreSensors, this.handleScoreSensor, null, this);

    this.activeSensors = [];

    // The tap that starts the run is also the first flap
    this.flap();
  }

  update(time, delta) {
    const frames = framesIn(delta);
    this.updateFx(delta);

    // Slide from the start screen's framing into the playing one
    const camera = this.cameras.main;
    const target = -(this.registry.get('view') ?? 0);
    const gap = target - camera.scrollY;
    camera.scrollY = Math.abs(gap) < 1 ? target : camera.scrollY + gap * (1 - Math.pow(0.82, frames));

    if (this.isGameOver) return;
    this.clock += delta;

    // Scroll Backgrounds (faster when dashing)
    this.scenery.scroll(frames * (this.isDashing ? 2.5 : 1));

    // Smooth Cat Rotation/Angle slerp (Parabolic fluid Flappy flight arc)
    if (this.player.body.velocity.y < 0) {
      // Flapping up: smoothly ease angle towards -22 deg
      this.player.angle = Phaser.Math.Linear(this.player.angle, -22, 1 - Math.pow(1 - 0.22, frames));
    } else if (this.player.body.velocity.y > 0) {
      // Falling down: smoothly pitch towards +72 deg proportional to falling speed
      const targetDown = Math.min(72, (this.player.body.velocity.y / 480) * 72);
      this.player.angle = Phaser.Math.Linear(this.player.angle, targetDown, 1 - Math.pow(1 - 0.09, frames));
    }

    // Boundary check: the river ends the run, the top edge only holds the cat back
    if (this.player.y > WATER_Y - 18) {
      if (this.isDashing) {
        this.player.y = WATER_Y - 18;
        this.player.body.setVelocityY(-150); // bounce up slightly
      } else {
        this.hitObstacle();
      }
    }
    if (this.player.y < -30) {
      this.player.y = -30;
      this.player.body.setVelocityY(this.isDashing ? 150 : 0);
    }

    // Clean up offscreen obstacles safely
    const children = [...this.satowGroup.getChildren()];
    children.forEach((child) => {
      if (child && child.x < -100) {
        child.destroy();
      }
    });

    // Check pipe scoring by X position (100% reliable Flappy Bird scoring pattern)
    if (this.pipePairs) {
      for (let i = 0; i < this.pipePairs.length; i++) {
        const pair = this.pipePairs[i];
        if (!pair.scored && pair.top && pair.top.active) {
          if (pair.top.x <= this.player.x) {
            pair.scored = true;
            this.addScore();
          }
        }
      }
      this.pipePairs = this.pipePairs.filter(p => p.top && p.top.active && p.top.x > -100);
    }

    // Clean up offscreen kitchen knives
    if (this.knifeGroup) {
      this.knifeGroup.getChildren().forEach((knife) => {
        if (knife && knife.x < -50) {
          knife.destroy();
        }
      });
    }

    // Clean up offscreen beans
    if (this.beanGroup) {
      this.beanGroup.getChildren().forEach((bean) => {
        if (bean && bean.x < -100) {
          bean.destroy();
        }
      });
    }

    // Pods, their beans and score sensors sway together from 15 points on
    const sway = (child) => {
      if (child && child.active && child.sway?.moving) {
        child.y = child.initialY + Math.sin((this.clock - child.spawnTime) * child.sway.frequency) * child.sway.amplitude;
      }
    };
    this.satowGroup.getChildren().forEach(sway);
    this.beanGroup.getChildren().forEach(sway);
    this.activeSensors = this.activeSensors.filter((sensor) => sensor && sensor.active);
    this.activeSensors.forEach(sway);

    // Spawn and update Jetpack Flame Particles
    if (this.isDashing) {
      // Three flames per 60 Hz frame
      this.flameDebt = (this.flameDebt || 0) + 3 * frames;
      for (; this.flameDebt >= 1; this.flameDebt--) {
        const pX = this.player.x - (20 * this.player.scaleX) + Phaser.Math.Between(-4, 4);
        const pY = this.player.y + (2 * this.player.scaleY) + Phaser.Math.Between(-8, 8);
        const size = Phaser.Math.Between(2, 5) * 2 * this.player.scaleX;
        
        const rect = this.add.rectangle(pX, pY, size, size);
        rect.setDepth(4); // behind cat
        
        const colors = [0xff3333, 0xff9f00, 0xffea00, 0xffffff];
        const color = Phaser.Utils.Array.GetRandom(colors);
        rect.setFillStyle(color, 1.0);
        
        const vx = -Phaser.Math.Between(200, 500);
        const vy = Phaser.Math.Between(-50, 50);
        
        this.flameParticles.push({
          rect: rect,
          vx: vx,
          vy: vy,
          alpha: 1.0,
          scale: 1.0
        });
      }
    }
  }

  /** Flames and debris; keeps going after a crash so the hit plays out. */
  updateFx(delta) {
    // Update flame particles positions & shrink
    if (this.flameParticles && delta) {
      const dt = delta / 1000;
      this.flameParticles.forEach((p, idx) => {
        p.rect.x += p.vx * dt;
        p.rect.y += p.vy * dt;
        
        p.alpha -= 3.0 * dt;
        p.scale -= 2.0 * dt;
        
        if (p.alpha <= 0 || p.scale <= 0) {
          p.rect.destroy();
          this.flameParticles[idx] = null;
        } else {
          p.rect.setAlpha(p.alpha);
          p.rect.setScale(p.scale);
        }
      });
      this.flameParticles = this.flameParticles.filter(p => p !== null);
    }

    // Update FX particles (exploding debris from dash hits)
    if (this.fxParticles && delta) {
      const dt = delta / 1000;
      this.fxParticles.forEach((p, idx) => {
        p.rect.x += p.vx * dt;
        p.rect.y += p.vy * dt;
        
        // Add gravity to FX particles so they fall down naturally
        p.vy += 400 * dt;
        
        p.alpha -= 2.0 * dt;
        p.scale -= 1.5 * dt;
        
        if (p.alpha <= 0 || p.scale <= 0) {
          p.rect.destroy();
          this.fxParticles[idx] = null;
        } else {
          p.rect.setAlpha(p.alpha);
          p.rect.setScale(p.scale);
        }
      });
      this.fxParticles = this.fxParticles.filter(p => p !== null);
    }
  }

  flap() {
    if (this.isGameOver) return;

    // Set upward velocity
    this.player.body.setVelocityY(-315); // finely tuned responsive jump velocity

    // Play Pop-Pixel Chiptune flap sound + Phaser fallback + mobile tactile haptic
    pixelSound.play('flap');
    this.sample('jump', 0.28);
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(12); } catch (e) {}
    }

    // Subtle jump squish effect scaled properly
    const targetScale = this.isDashing ? 2 : 1;
    const squishScaleY = targetScale * 0.78;
    const squishScaleX = targetScale * 1.15;

    this.tweens.add({
      targets: this.player,
      scaleY: squishScaleY,
      scaleX: squishScaleX,
      duration: 75,
      yoyo: true,
      ease: 'Quad.easeOut',
      onComplete: () => {
        if (!this.isGameOver) {
          const resetScale = this.isDashing ? 2 : 1;
          this.player.scaleY = resetScale;
          this.player.scaleX = resetScale;
        }
      }
    });
  }

  spawnSatow() {
    if (this.isGameOver) return;

    const sway = swayFor(this.score);

    // Spawning parameters - Narrows gap progressively based on score (starts at 170px, shrinks to 125px)
    const gap = Math.max(125, 170 - this.score * 2.5);
    const minHeight = 52;
    const maxHeight = WORLD_H - 64 - gap - minHeight;
    const gapY = Phaser.Math.Between(minHeight, maxHeight);

    const spawnX = WORLD_W + 64;
    const speed = this.baseSpeed * this.speedMultiplier;

    // 1. Top Satow (hanging down, rim cap at the bottom edge; only its lowest 480px can be hit)
    const topSatow = this.physics.add.sprite(spawnX, gapY, 'satow_pod_long');
    this.satowGroup.add(topSatow);
    topSatow.setOrigin(0.5, 1); // Align rim cap at bottom edge of top pipe
    topSatow.setFlipY(true);    // Rim cap faces downward into the gap
    topSatow.setDepth(3);
    topSatow.body.allowGravity = false;
    topSatow.body.setImmovable(true);
    topSatow.body.setVelocityX(speed);
    
    // Forgiving 1:1 hitbox (avoids edge snagging)
    topSatow.body.setSize(38, 480);
    topSatow.body.setOffset(13, topSatow.height - 480);

    // Set scoring metadata for 100% reliable crossing check
    topSatow.isTopPipe = true;
    topSatow.hasScored = false;

    // Set movement coordinates
    topSatow.initialY = gapY;
    topSatow.sway = sway;
    topSatow.spawnTime = this.clock;

    // 2. Bottom Satow (pointing up, 1:1 pixel-crisp 64x480 texture with rim cap at top edge)
    const bottomSatow = this.physics.add.sprite(spawnX, gapY + gap, 'satow_pod');
    this.satowGroup.add(bottomSatow);
    bottomSatow.setOrigin(0.5, 0); // Align rim cap at top edge of bottom pipe
    bottomSatow.setDepth(3);
    bottomSatow.body.allowGravity = false;
    bottomSatow.body.setImmovable(true);
    bottomSatow.body.setVelocityX(speed);
    
    // Forgiving 1:1 hitbox
    bottomSatow.body.setSize(38, 480);
    bottomSatow.body.setOffset(13, 0);

    // Set movement coordinates
    bottomSatow.initialY = gapY + gap;
    bottomSatow.sway = sway;
    bottomSatow.spawnTime = this.clock;

    // 3. Invisible score sensor zone (placed between pipes)
    const scoreSensor = this.add.rectangle(spawnX + 32, gapY + gap / 2, 10, gap);
    this.physics.add.existing(scoreSensor);
    scoreSensor.body.allowGravity = false;
    scoreSensor.body.setVelocityX(speed);
    
    scoreSensor.initialY = gapY + gap / 2;
    scoreSensor.sway = sway;
    scoreSensor.spawnTime = this.clock;
    if (this.scoreSensors) {
      this.scoreSensors.add(scoreSensor);
    }
    if (this.activeSensors) {
      this.activeSensors.push(scoreSensor);
    }
    
    // Register pipe pair for foolproof scoring
    if (this.pipePairs) {
      this.pipePairs.push({
        top: topSatow,
        bottom: bottomSatow,
        sensor: scoreSensor,
        scored: false
      });
    }

    // Destroy sensor after it goes offscreen
    this.time.delayedCall(4000, () => {
      if (scoreSensor && scoreSensor.active) {
        scoreSensor.destroy();
      }
    });

    // 4. Spawning a Satow Bean with 12% probability in the middle of the gap (Super Satow Dash item)
    if (Phaser.Math.Between(1, 100) <= 12) {
      const bean = this.physics.add.sprite(spawnX, gapY + gap / 2, 'satow_bean');
      this.beanGroup.add(bean);
      bean.setDepth(6);
      bean.body.allowGravity = false;
      bean.body.setImmovable(true);
      bean.body.setVelocityX(speed);
      
      bean.initialY = gapY + gap / 2;
      bean.sway = sway;
      bean.spawnTime = this.clock;

      // Luminous pulsating reward animation (clearly shows it is a friendly collectible)
      this.tweens.add({
        targets: bean,
        scaleX: 1.25,
        scaleY: 1.25,
        duration: 350,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut'
      });
    }
  }

  addScore() {
    if (this.isGameOver) return;

    this.score += 1;
    const rankInfo = getArcadeRank(this.score);

    this.game.events.emit('arcade:score', this.score);

    const currentTier = rankInfo.rank || rankInfo.tier || 'C';
    if (currentTier !== this.currentRankTier) {
      this.currentRankTier = currentTier;
      pixelSound.play('rank_up');
    } else {
      pixelSound.play('point');
    }

    // Play Phaser point sound backup & mobile haptics
    this.sample('point', 0.35);
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(15); } catch (e) {}
    }

    const popup = this.add.text(this.player.x + 24, this.player.y - 14, '+1', POPUP_STYLE).setOrigin(0.5).setDepth(110);

    this.tweens.add({
      targets: popup,
      y: popup.y - 32,
      alpha: 0,
      scaleX: 1.25,
      scaleY: 1.25,
      duration: 400,
      ease: 'Quad.easeOut',
      onComplete: () => popup.destroy()
    });

    // Increase speed difficulty recursively on score if not dashing
    if (!this.isDashing) {
      this.speedMultiplier = Math.min(1.8, 1.0 + this.score * 0.05);
    }
    
    // Scale spawn delay to maintain horizontal obstacle gaps
    try {
      if (this.spawnTimer) {
        const newDelay = 1800 / this.speedMultiplier;
        this.spawnTimer.delay = newDelay;
      }
      if (this.knifeTimer) {
        this.knifeTimer.delay = Math.max(1200, 2800 - this.score * 120);
      }
    } catch (e) {}
    
    // Instantly accelerate active obstacles
    const currentSpeed = this.baseSpeed * this.speedMultiplier;
    this.satowGroup.getChildren().forEach((child) => {
      if (child && child.body) {
        child.body.setVelocityX(currentSpeed);
      }
    });
    
    if (this.beanGroup) {
      this.beanGroup.getChildren().forEach((bean) => {
        if (bean && bean.body) {
          bean.body.setVelocityX(currentSpeed);
        }
      });
    }
    
    if (this.knifeGroup) {
      this.knifeGroup.getChildren().forEach((knife) => {
        if (knife && knife.body) {
          knife.body.setVelocityX(currentSpeed * 1.5);
        }
      });
    }

    if (this.scoreSensors) {
      this.scoreSensors.getChildren().forEach((s) => {
        if (s && s.body) {
          s.body.setVelocityX(currentSpeed);
        }
      });
    }
  }

  handleScoreSensor(player, sensor) {
    if (this.isGameOver) return;
    if (sensor && sensor.active) {
      if (this.pipePairs) {
        const pair = this.pipePairs.find(p => p.sensor === sensor);
        if (pair && !pair.scored) {
          pair.scored = true;
          this.addScore();
        }
      }
      sensor.destroy();
    }
  }

  triggerKnifeHazard() {
    if (this.isGameOver || this.score < 3) return;
    
    // Choose a random height for the knife (aligned to where the cat flies)
    const minHeight = 80;
    const maxHeight = WORLD_H - 140;
    const targetY = Phaser.Math.Between(minHeight, maxHeight);
    
    // Play Pop-Pixel Warning Beep!
    pixelSound.play('warning');

    // Danger Telegraph Laser Guide Line (Crimson red)
    const dangerLine = this.add.rectangle(WORLD_W / 2, targetY, WORLD_W, 2, 0xef4444, 0.45).setDepth(18);

    // Show Warning Icon flashing at the right edge
    const warningX = WORLD_W - 40;
    const warningIcon = this.add.image(warningX, targetY, 'warning_icon').setDepth(20);
    
    // Flashing warning sign (blinks 3 times)
    this.tweens.add({
      targets: [warningIcon, dangerLine],
      alpha: 0.1,
      duration: 150,
      yoyo: true,
      repeat: 2,
      onComplete: () => {
        warningIcon.destroy();
        dangerLine.destroy();
        if (!this.isGameOver) {
          this.spawnKnife(targetY);
        }
      }
    });
  }

  spawnKnife(targetY) {
    const spawnX = WORLD_W + 32;
    const knife = this.physics.add.sprite(spawnX, targetY, 'kitchen_knife');
    this.knifeGroup.add(knife);
    
    knife.body.allowGravity = false;
    knife.body.setImmovable(true);
    
    // Knife is 50% faster than standard Satow obstacles
    const knifeSpeed = this.baseSpeed * this.speedMultiplier * 1.5;
    knife.body.setVelocityX(knifeSpeed);
    
    // Spin the knife!
    knife.body.setAngularVelocity(360);
    
    // Setup forgiving custom hitbox
    knife.body.setSize(18, 10);
    knife.body.setOffset(7, 11);
    
    knife.setDepth(15);

    // Crimson danger trail sparks behind the flying knife
    const trailTimer = this.time.addEvent({
      delay: 50,
      repeat: 35,
      callback: () => {
        if (!knife || !knife.active) {
          trailTimer.destroy();
          return;
        }
        const spark = this.add.rectangle(knife.x + Phaser.Math.Between(-3, 3), knife.y + Phaser.Math.Between(-3, 3), 4, 4, 0xef4444, 0.75).setDepth(14);
        this.tweens.add({
          targets: spark,
          alpha: 0,
          scaleX: 0.2,
          scaleY: 0.2,
          duration: 180,
          onComplete: () => spark.destroy()
        });
      }
    });
  }

  hitObstacle() {
    if (this.isGameOver || this.isDashing || this.isInvincible) return;
    this.isGameOver = true;

    // Mobile tactile feedback on collision
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate([40, 50, 40]); } catch (e) {}
    }

    // Pause physics and timers
    this.physics.pause();
    this.spawnTimer.destroy();
    if (this.knifeTimer) this.knifeTimer.destroy();
    
    // Stop flap anim
    this.player.stop();

    // Clean up flame particles
    if (this.flameParticles) {
      this.flameParticles.forEach(p => {
        if (p && p.rect) p.rect.destroy();
      });
      this.flameParticles = [];
    }

    this.game.events.emit('arcade:hit');

    // Play Pop-Pixel hit crunch + Phaser backup
    pixelSound.play('hit');
    this.sample('hit', 0.4);

    this.player.setTint(0xff5544);

    // Spawn impact debris particles (cat fur orange/white & satow pod green)
    const pX = this.player.x;
    const pY = this.player.y;
    for (let i = 0; i < 18; i++) {
      const size = Phaser.Math.Between(3, 7);
      const rect = this.add.rectangle(pX, pY, size, size).setDepth(20);
      const colors = [0xff9f43, 0xd35400, 0xffffff, 0x39FF14, 0x006400];
      rect.setFillStyle(Phaser.Utils.Array.GetRandom(colors), 1.0);
      
      const angle = Phaser.Math.FloatBetween(0, Math.PI * 2);
      const speed = Phaser.Math.Between(80, 300);
      this.fxParticles.push({
        rect,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 80,
        alpha: 1.0,
        scale: 1.0
      });
    }

    if (!this.registry.get('still')) {
      this.time.delayedCall(60, () => {
        this.cameras.main.shake(220, 0.022);
        this.cameras.main.flash(100, 246, 242, 234, true);
      });
    }

    // The cat drops into the river before the result shows
    this.tweens.add({
      targets: this.player,
      y: WATER_Y + 40,
      angle: 90,
      delay: 160,
      duration: Math.max(180, (WATER_Y + 40 - this.player.y) * 0.9),
      ease: 'Quad.easeIn',
      onComplete: () => this.player.setVisible(false)
    });

    this.time.delayedCall(900, () => {
      this.sample('gameover', 0.45);
      this.game.events.emit('arcade:over', this.score);
    });
  }

  collectBean(player, bean) {
    if (this.isGameOver) return;
    
    // Destroy the bean
    bean.destroy();
    
    // Play Pop-Pixel Super Satow Bean fanfare + tactile haptic
    pixelSound.play('bean_powerup');
    this.sample('point', 0.45);
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate([25, 35]); } catch (e) {}
    }

    // Floating Powerup Banner
    const popup = this.add.text(this.player.x, this.player.y - 28, 'BOOST!', POPUP_STYLE).setOrigin(0.5).setDepth(110);
    this.tweens.add({
      targets: popup,
      y: popup.y - 36,
      alpha: 0,
      duration: 750,
      ease: 'Quad.easeOut',
      onComplete: () => popup.destroy()
    });
    
    // Set dash state
    this.isDashing = true;
    
    // Giant scale animation
    this.tweens.add({
      targets: this.player,
      scaleX: 2,
      scaleY: 2,
      duration: 200,
      ease: 'Quad.easeOut'
    });
    
    // Boost speed multiplier
    this.speedMultiplier = 2.5;
    
    // Accelerate everything
    const currentSpeed = this.baseSpeed * this.speedMultiplier;
    this.satowGroup.getChildren().forEach((child) => {
      if (child.body) {
        child.body.setVelocityX(currentSpeed);
      }
    });
    if (this.beanGroup) {
      this.beanGroup.getChildren().forEach((b) => {
        if (b.body) {
          b.body.setVelocityX(currentSpeed);
        }
      });
    }
    if (this.knifeGroup) {
      this.knifeGroup.getChildren().forEach((knife) => {
        if (knife.body) {
          knife.body.setVelocityX(currentSpeed * 1.5);
        }
      });
    }
    
    // Set timer to end dash after 2 seconds (2000 ms)
    if (this.dashTimer) {
      this.dashTimer.destroy();
    }
    this.dashTimer = this.time.delayedCall(2000, this.endDash, [], this);
  }

  endDash() {
    if (this.isGameOver) return;
    
    this.isDashing = false;
    
    // Shrink scale animation
    this.tweens.add({
      targets: this.player,
      scaleX: 1,
      scaleY: 1,
      duration: 300,
      ease: 'Quad.easeOut'
    });
    
    // Revert speed multiplier based on current score
    this.speedMultiplier = Math.min(1.8, 1.0 + this.score * 0.05);
    
    // Revert speed of active elements
    const currentSpeed = this.baseSpeed * this.speedMultiplier;
    this.satowGroup.getChildren().forEach((child) => {
      if (child.body) {
        child.body.setVelocityX(currentSpeed);
      }
    });
    if (this.beanGroup) {
      this.beanGroup.getChildren().forEach((b) => {
        if (b.body) {
          b.body.setVelocityX(currentSpeed);
        }
      });
    }
    if (this.knifeGroup) {
      this.knifeGroup.getChildren().forEach((knife) => {
        if (knife.body) {
          knife.body.setVelocityX(currentSpeed * 1.5);
        }
      });
    }
    
    // Safety invincibility blink (0.5 seconds)
    this.isInvincible = true;
    this.tweens.add({
      targets: this.player,
      alpha: 0.3,
      duration: 100,
      yoyo: true,
      repeat: 4,
      onComplete: () => {
        this.player.alpha = 1.0;
        this.isInvincible = false;
      }
    });
  }

  dashOverlapObstacle(player, obstacle) {
    if (this.isGameOver) return;
    if (this.isDashing || this.isInvincible) {
      if (!obstacle.fxTriggered) {
        obstacle.fxTriggered = true;
        pixelSound.play('smash');
        
        if (!this.registry.get('still')) this.cameras.main.shake(100, 0.005);
        
        // Spawn 15 pixel debris particles (green, yellow, white)
        const fxX = player.x + 32;
        const fxY = player.y;
        for (let i = 0; i < 15; i++) {
          const size = Phaser.Math.Between(4, 8);
          const rect = this.add.rectangle(fxX, fxY, size, size);
          rect.setDepth(15);
          
          const colors = [0x39FF14, 0x006400, 0xFFD700, 0xffffff];
          const color = Phaser.Utils.Array.GetRandom(colors);
          rect.setFillStyle(color, 1.0);
          
          const angle = Phaser.Math.FloatBetween(0, Math.PI * 2);
          const speed = Phaser.Math.Between(100, 300);
          const vx = Math.cos(angle) * speed;
          const vy = Math.sin(angle) * speed;
          
          this.fxParticles.push({
            rect: rect,
            vx: vx,
            vy: vy,
            alpha: 1.0,
            scale: 1.0
          });
        }
      }
    }
  }

  dashOverlapKnife(player, knife) {
    if (this.isGameOver) return;
    if (this.isDashing || this.isInvincible) {
      if (!knife.fxTriggered) {
        knife.fxTriggered = true;
        pixelSound.play('smash');
        
        if (!this.registry.get('still')) this.cameras.main.shake(100, 0.005);
        
        // Spawn 10 steel spark particles (white, silver, light-blue)
        const fxX = player.x + 32;
        const fxY = player.y;
        for (let i = 0; i < 10; i++) {
          const size = Phaser.Math.Between(3, 6);
          const rect = this.add.rectangle(fxX, fxY, size, size);
          rect.setDepth(15);
          
          const colors = [0xffffff, 0xa5b1c2, 0x778ca3, 0xffea00];
          const color = Phaser.Utils.Array.GetRandom(colors);
          rect.setFillStyle(color, 1.0);
          
          const angle = Phaser.Math.FloatBetween(0, Math.PI * 2);
          const speed = Phaser.Math.Between(120, 350);
          const vx = Math.cos(angle) * speed;
          const vy = Math.sin(angle) * speed;
          
          this.fxParticles.push({
            rect: rect,
            vx: vx,
            vy: vy,
            alpha: 1.0,
            scale: 1.0
          });
        }
      }
    }
  }
}
