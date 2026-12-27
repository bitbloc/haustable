/**
 * TaiPlaMiniGame.jsx
 * Tai-Pla Run: jump along the Mekong promenade, collect the three ingredients, dodge the rest.
 * Screens around the game come from ui/ArcadeScreens; art comes from TaiPla128Renderer.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import confetti from 'canvas-confetti';
import { taiPlaRenderer } from './renderers/TaiPla128Renderer';
import { pixelSound } from './utils/pixelSoundEngine';
import { taiPlaMusic, BGM_TRACKS } from './utils/taiPlaMusic';
import { STEP_MS, takeSteps } from './utils/stageFit';
import { useStage } from './ui/useStage';
import { useArcadeRun } from './ui/useArcadeRun';
import { ArcadeButton, ArcadeOverlay, ArcadeShell, PixelSprite } from './ui/ArcadeScreens';

const WORLD_W = 480;
const WORLD_H = 700;
const GROUND_Y = 550;
const HERO_X = 75;
const STEP_S = STEP_MS / 1000;
const CRASH_S = 0.55; // the hit plays out before the result shows

function PixelCharAvatar({ charId, size = 48, animate = false }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    let animId = null;
    let tick = 0;

    const draw = () => {
      ctx.clearRect(0, 0, 48, 48);
      const sheet = taiPlaRenderer.sprites[charId] || taiPlaRenderer.sprites.tai_pla;
      if (sheet) {
        const frameIdx = animate ? Math.floor((tick / 8) % 4) : 0;
        ctx.drawImage(sheet, frameIdx * 48, 0, 48, 48, 0, 0, 48, 48);
      }
      if (animate) {
        tick++;
        animId = requestAnimationFrame(draw);
      }
    };
    draw();
    return () => {
      if (animId) cancelAnimationFrame(animId);
    };
  }, [charId, animate]);

  return (
    <canvas
      ref={ref}
      width={48}
      height={48}
      style={{ width: size, height: size, imageRendering: 'pixelated' }}
      className="shrink-0 block"
    />
  );
}

const CHARACTERS = {
  tai_pla: {
    id: 'tai_pla',
    shortName: 'ไตปลามอน',
    trait: 'กระโดดได้ 2 ชั้น',
    maxJumps: 2,
    godModeBonus: 0,
    magnetRadius: 65,
    jumpPower: -17.2,
    doubleJumpPower: -15.2
  },
  som_satow: {
    id: 'som_satow',
    shortName: 'ส้มสะตอ',
    trait: 'กินสะตอแล้วร่างทองอยู่นานขึ้น',
    maxJumps: 1,
    godModeBonus: 1.0,
    magnetRadius: 65,
    jumpPower: -17.5
  },
  khao_lam: {
    id: 'khao_lam',
    shortName: 'ข้าวหลาม',
    trait: 'ดูดวัตถุดิบจากระยะไกล',
    maxJumps: 1,
    godModeBonus: 0,
    magnetRadius: 105,
    jumpPower: -17.0
  },
  barista_cat: {
    id: 'barista_cat',
    shortName: 'บาริสต้า',
    trait: 'กระโดดสูง 2 ชั้น',
    maxJumps: 2,
    godModeBonus: 0.5,
    magnetRadius: 80,
    jumpPower: -18.2,
    doubleJumpPower: -16.0
  },
  baby_naga: {
    id: 'baby_naga',
    shortName: 'นาคาน้อย',
    trait: 'กระโดดได้ 3 ชั้น',
    maxJumps: 3,
    godModeBonus: 1.0,
    magnetRadius: 95,
    jumpPower: -16.5,
    doubleJumpPower: -14.5
  }
};

// Vibration that matches each sound, on phones that support it
const triggerHaptic = (type) => {
  if (typeof navigator === 'undefined' || !navigator.vibrate) return;
  try {
    if (type === 'jump') navigator.vibrate(10);
    else if (type === 'double_jump') navigator.vibrate([10, 10]);
    else if (type === 'collect') navigator.vibrate(15);
    else if (type === 'pot_complete') navigator.vibrate([25, 35, 25]);
    else if (type === 'god_mode') navigator.vibrate([30, 40, 50]);
    else if (type === 'fever_start') navigator.vibrate([35, 45, 55]);
    else if (type === 'smash') navigator.vibrate([20, 30]);
    else if (type === 'hit') navigator.vibrate([40, 50, 40]);
    else if (type === 'spring') navigator.vibrate([15, 25]);
    else if (type === 'thunder') navigator.vibrate([30, 20, 40]);
    else if (type === 'mortar_smash') navigator.vibrate([50, 40, 60]);
    else if (type === 'tier_up') navigator.vibrate([20, 30, 40]);
  } catch (e) {}
};

function sfx(type) {
  if (!pixelSound.isSoundEnabled()) return;
  // Off the tap itself, so a jump never waits for audio
  setTimeout(() => {
    pixelSound.play(type);
    triggerHaptic(type);
  }, 0);
}

function createWorld(char, from = {}) {
  return {
    charId: char.id,
    catX: HERO_X,
    catY: GROUND_Y,
    catVy: 0,
    isGrounded: true,
    jumpCount: 0,
    maxJumps: char.maxJumps,
    coyoteTimer: 0,
    jumpBufferTimer: 0,
    godModeTimer: 0,
    godModeDuration: 2.5 + char.godModeBonus,
    feverTimer: 0,
    happiness: 0,
    score: 0,
    distanceRun: 0,
    lastDistanceScore: 0,
    potIngredients: { fish: 0, satow: 0, bamboo: 0 },
    items: [],
    monsters: [],
    elements: [],
    particles: [],
    floatingTexts: [],
    clock: 0, // game time in ms; stands still while paused
    lastSpawn: 0,
    lastUiSync: 0,
    groundY: GROUND_Y,
    speed: 4.8,
    frame: 0,
    scaleX: 1.0,
    scaleY: 1.0,
    magnetRadius: char.magnetRadius,
    spicyTier: 1,
    hitShakeTimer: 0,
    crashTimer: 0,
    view: 0, // where the world's y = 0 sits on the stage
    ...from
  };
}

const EMPTY_POT = { fish: 0, satow: 0, bamboo: 0 };
const POT_ITEMS = ['fish', 'satow', 'bamboo'];
const HOW_TO = [
  { text: 'แตะจอเพื่อกระโดด', art: 'hero' },
  { text: 'เก็บครบ 3 อย่าง ได้แต้มเพิ่ม', art: 'pot' },
  { text: 'ชนแล้วจบเกม', art: 'danger' }
];

function HowToArt({ kind, charId }) {
  const s = taiPlaRenderer.sprites;
  if (kind === 'hero') return <PixelSprite image={s[charId]} crop={[4 * 48, 0, 48, 48]} className="-my-2" />;
  if (kind === 'pot') return POT_ITEMS.map((id) => <PixelSprite key={id} image={s[id]} />);
  return (
    <>
      <PixelSprite image={s.hop_chili} crop={[0, 0, 36, 38]} />
      <PixelSprite image={s.hawk} crop={[0, 0, 38, 38]} />
    </>
  );
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export default function TaiPlaMiniGame({ onClaimScore, onBackToHub, stats, locked = false, musicOff = false }) {
  const [charId, setCharId] = useState('tai_pla');
  const [trackId, setTrackId] = useState(BGM_TRACKS[0].id);
  const [pot, setPot] = useState(EMPTY_POT);
  const [isFever, setIsFever] = useState(false);

  const { shellRef, stage } = useStage(WORLD_W, WORLD_H);
  const canvasRef = useRef(null);
  const sheetRef = useRef(0);
  const lastTapRef = useRef(0);
  const gameRef = useRef(null);
  if (gameRef.current === null) gameRef.current = createWorld(CHARACTERS.tai_pla);

  const jump = useCallback(() => {
    const now = performance.now();
    if (now - lastTapRef.current < 35) return;
    lastTapRef.current = now;

    const g = gameRef.current;
    const char = CHARACTERS[g.charId] || CHARACTERS.tai_pla;

    // Ground jump (or near-ground early tap within 22px while falling)
    const isNearGroundLanding = !g.isGrounded && g.catVy > 0 && (g.groundY - g.catY) <= 22 && g.jumpCount >= g.maxJumps;
    if (g.isGrounded || g.coyoteTimer > 0 || isNearGroundLanding) {
      g.catVy = char.jumpPower || -17.2;
      g.catY = Math.min(g.catY, g.groundY) - 6;
      g.isGrounded = false;
      g.jumpCount = 1;
      g.coyoteTimer = 0;
      g.jumpBufferTimer = 0;
      g.scaleX = 0.82;
      g.scaleY = 1.28;
      sfx('jump');

      // Sparkle / Dust particles on jump
      for (let i = 0; i < 6; i++) {
        g.particles.push({
          x: g.catX + 18 + (Math.random() * 12 - 6),
          y: g.groundY - 2,
          vx: (Math.random() - 0.7) * 2.5,
          vy: -Math.random() * 2.5,
          size: Math.random() * 4 + 2,
          color: g.feverTimer > 0 ? '#fde047' : (g.godModeTimer > 0 ? '#eab308' : '#fbbf24'),
          life: 0.75
        });
      }
    }
    // Mid-air Double / Triple Jump
    else if (g.jumpCount < g.maxJumps) {
      g.catVy = char.doubleJumpPower || -15.2;
      g.catY -= 4;
      g.jumpCount += 1;
      const isTriple = g.jumpCount >= 3;
      g.scaleX = 0.78;
      g.scaleY = 1.32;
      sfx(isTriple ? 'triple_jump' : 'double_jump');

      // Ring of spin sparkles for mid-air flip
      for (let i = 0; i < (isTriple ? 12 : 8); i++) {
        const angle = (i / (isTriple ? 12 : 8)) * Math.PI * 2;
        g.particles.push({
          x: g.catX + 20 + Math.cos(angle) * 14,
          y: g.catY - 22 + Math.sin(angle) * 14,
          vx: Math.cos(angle) * 3.2,
          vy: Math.sin(angle) * 3.2,
          size: isTriple ? 4 : 3,
          color: isTriple ? '#facc15' : '#38bdf8',
          life: 0.65
        });
      }
    } else {
      g.jumpBufferTimer = 0.24;
    }
  }, []);

  const begin = useCallback(() => {
    const char = CHARACTERS[charId];
    // Carry the scenery over, so the start screen turns into the run without a jump
    const { catX, view, distanceRun } = gameRef.current;
    gameRef.current = createWorld(char, { catX, view, distanceRun, lastDistanceScore: distanceRun });
    setPot(EMPTY_POT);
    setIsFever(false);
    sfx('meow');
  }, [charId]);

  const run = useArcadeRun({ bestKey: 'tai_pla_high_score', locked, onClaimScore, onAction: jump, onStart: begin });
  const { phase, running, setScore, finish } = run;

  const musicOn = running && run.soundOn && !musicOff;
  useEffect(() => {
    if (!musicOn) return undefined;
    taiPlaMusic.start(trackId, isFever);
    return () => taiPlaMusic.stop();
  }, [musicOn, trackId, isFever]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const g = gameRef.current;
    const view = Math.round(g.view / 2) * 2;
    const above = Math.max(0, view);

    ctx.imageSmoothingEnabled = false;
    // Not cleared: when the screen shakes, the last frame fills the edges it uncovers
    ctx.save();
    if (g.hitShakeTimer > 0) {
      const shake = g.hitShakeTimer * 16;
      ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    }
    ctx.translate(0, view);

    taiPlaRenderer.drawBackground(ctx, WORLD_W, canvas.height - view, g.groundY, g.distanceRun, g.frame, g.spicyTier, g.feverTimer, above);
    g.elements.forEach((elem) => taiPlaRenderer.drawElement(ctx, elem, g.frame, g.groundY));
    g.items.forEach((item) => taiPlaRenderer.drawItem(ctx, item, g.frame));
    g.monsters.forEach((mon) => taiPlaRenderer.drawEnemy(ctx, mon, g.frame, g.groundY, above));
    taiPlaRenderer.drawCharacter(
      ctx,
      g.charId,
      g.catX,
      g.catY,
      g.frame,
      g.isGrounded,
      g.godModeTimer,
      g.feverTimer,
      g.scaleX,
      g.scaleY,
      g.groundY
    );

    g.particles.forEach((p) => {
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x, p.y, p.size * p.life, p.size * p.life);
    });

    ctx.font = '700 26px "Pixelify Sans", monospace';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#1A1A1A';
    g.floatingTexts.forEach((ft) => {
      ctx.strokeText(ft.text, ft.x, ft.y);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
    });
    ctx.restore();
  }, []);

  // The world runs in fixed 60 Hz steps, so it is equally fast on every screen
  useEffect(() => {
    if (!stage || phase !== 'playing' || !running) return undefined;
    const g = gameRef.current;
    const dt = STEP_S;

    const fadeEffects = () => {
      g.hitShakeTimer = Math.max(0, g.hitShakeTimer - dt);
      g.particles.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.life -= dt * 1.5;
      });
      g.particles = g.particles.filter((p) => p.life > 0);
      g.floatingTexts.forEach((ft) => {
        ft.y -= 20 * dt;
        ft.life -= dt;
      });
      g.floatingTexts = g.floatingTexts.filter((ft) => ft.life > 0);
    };

    const crash = () => {
      g.crashTimer = CRASH_S;
      g.hitShakeTimer = 0.28;
      taiPlaMusic.stop();
      sfx('hit');
      for (let p = 0; p < 20; p++) {
        g.particles.push({
          x: g.catX + 16,
          y: g.catY - 12,
          vx: (Math.random() - 0.5) * 8,
          vy: (Math.random() - 0.5) * 8,
          size: Math.random() * 5 + 3,
          color: Math.random() > 0.5 ? '#ef4444' : '#ea580c',
          life: 0.9
        });
      }
      setScore(g.score);
    };

    const step = () => {
      if (g.crashTimer > 0) {
        g.crashTimer -= dt;
        fadeEffects();
        if (g.crashTimer <= 0) finish(g.score);
        return;
      }

      g.clock += STEP_MS;
      g.frame++;
      g.distanceRun += g.speed;

      // Slide from the start screen's framing into the playing one
      g.view += (stage.top - g.view) * 0.18;
      if (Math.abs(stage.top - g.view) < 1) g.view = stage.top;
      g.catX += (HERO_X - g.catX) * 0.18;
      if (Math.abs(HERO_X - g.catX) < 1) g.catX = HERO_X;

      // 1. God Mode Timer
      if (g.godModeTimer > 0) {
        g.godModeTimer = Math.max(0, g.godModeTimer - dt);
      }

      // 2. Happy Fever Mode Timer (8 seconds of 2x Multiplier + Golden Joy)
      if (g.feverTimer > 0) {
        g.feverTimer = Math.max(0, g.feverTimer - dt);
      }

      // 3. Distance Milestone (build happiness smoothly while running; points are earned strictly from actions & ingredients)
      if (g.distanceRun - g.lastDistanceScore >= 140) {
        g.lastDistanceScore = g.distanceRun;
        g.happiness = Math.min(100, g.happiness + 2.5);
      }

      // Check Happiness Meter Trigger for Happy Fever Mode
      if (g.happiness >= 100 && g.feverTimer <= 0) {
        g.happiness = 0;
        g.feverTimer = 8.0;
        sfx('fever_start');

        confetti({
          particleCount: 70,
          spread: 60,
          origin: { y: 0.5 },
          colors: ['#fde047', '#f97316', '#22c55e', '#38bdf8'],
          disableForReducedMotion: true
        });

        g.floatingTexts.push({
          x: g.catX + 10,
          y: g.catY - 48,
          text: 'FEVER ×2',
          color: '#f59e0b',
          life: 1.5
        });
      }

      // 4. Progressive Difficulty & 4 Spicy Tiers Scaling (Calibrated to 10 / 20 / 35 / 40 PTS)
      let tier = 1;
      if (g.score >= 35) {
        tier = 4;
        g.speed = Math.min(12.5, 9.5 + Math.floor((g.score - 35) / 5) * 0.35);
      } else if (g.score >= 20) {
        tier = 3;
        g.speed = Math.min(9.5, 7.5 + Math.floor((g.score - 20) / 4) * 0.32);
      } else if (g.score >= 10) {
        tier = 2;
        g.speed = Math.min(7.5, 5.8 + Math.floor((g.score - 10) / 3) * 0.25);
      } else {
        tier = 1;
        g.speed = Math.min(5.8, 4.6 + Math.floor(g.score / 3) * 0.22);
      }

      if (tier !== g.spicyTier) {
        g.spicyTier = tier;
        sfx('tier_up');

        g.floatingTexts.push({
          x: WORLD_W / 2 - 52,
          y: 150,
          text: `LEVEL ${tier}`,
          color: tier === 4 ? '#ef4444' : (tier === 3 ? '#f97316' : '#eab308'),
          life: 1.5
        });
      }

      if (g.clock - g.lastUiSync >= 200) {
        g.lastUiSync = g.clock;
        setIsFever(g.feverTimer > 0);
      }

      // 5. Platformer Physics (Crisp & Snappy Arcade Drop)
      if (g.isGrounded) {
        g.coyoteTimer = 0.12;
        g.jumpCount = 0;
      } else {
        g.coyoteTimer = Math.max(0, g.coyoteTimer - dt);
      }

      g.jumpBufferTimer = Math.max(0, g.jumpBufferTimer - dt);

      const gravity = g.catVy > 0 ? 48 : 40; // Snappy, decisive gravity for 700px height
      g.catVy += gravity * dt;
      g.catY += g.catVy;

      g.scaleX += (1.0 - g.scaleX) * 0.2;
      g.scaleY += (1.0 - g.scaleY) * 0.2;

      // Ground Collision
      if (g.catY >= g.groundY) {
        if (!g.isGrounded) {
          g.scaleX = 1.25;
          g.scaleY = 0.75;
          if (g.jumpBufferTimer > 0) {
            jump();
          }
        }
        if (g.isGrounded || g.catVy >= 0) {
          g.catY = g.groundY;
          g.catVy = 0;
          g.isGrounded = true;
          g.jumpCount = 0;
        }
      }

      // 6. Spawn Director (Enemies, Elements, Ingredients based on Tier)
      let spawnInterval = 1050 - g.score * 20;
      if (g.spicyTier === 2) spawnInterval = 850 - (g.score - 10) * 14;
      else if (g.spicyTier === 3) spawnInterval = 680 - (g.score - 20) * 10;
      else if (g.spicyTier === 4) spawnInterval = 500;
      spawnInterval = Math.max(460, spawnInterval);

      if (g.clock - g.lastSpawn > spawnInterval) {
        g.lastSpawn = g.clock;

        // A. Chance to spawn an Interactive Element (Satow Spring in Tier 3+, Steam Jet in Tier 2+)
        const hasSpring = g.elements.some(e => e.type === 'satow_spring');
        const hasSteam = g.elements.some(e => e.type === 'steam_jet');

        if (g.spicyTier >= 3 && !hasSpring && Math.random() < 0.20) {
          g.elements.push({
            type: 'satow_spring',
            x: WORLD_W + 40,
            width: 36,
            isCompressed: false,
            compressTimer: 0
          });
        } else if (g.spicyTier >= 2 && !hasSteam && Math.random() < 0.22) {
          g.elements.push({
            type: 'steam_jet',
            x: WORLD_W + 40,
            width: 28,
            cycleTimer: 0,
            isBursting: false
          });
        } 
        // B. Spawn Hazard Monster or Food Item
        else {
          // In high tiers or God Mode, heavily bias towards monsters
          const monsterChance = g.godModeTimer > 0 ? 0.90 : (g.spicyTier >= 3 ? 0.72 : (g.spicyTier >= 2 ? 0.58 : 0.45));
          const isMonster = Math.random() < monsterChance;

          if (isMonster) {
            const r = Math.random();
            let monsterType = 'hop_chili';

            if (g.spicyTier === 4) {
              // Tier 4: Giant Mortar, Naga Thunder, Hot Runner, Hawk
              if (r > 0.65) monsterType = 'giant_mortar';
              else if (r > 0.42) monsterType = 'naga_thunder';
              else if (r > 0.20) monsterType = 'hot_runner';
              else monsterType = 'hawk';
            } else if (g.spicyTier === 3) {
              // Tier 3: Hot Runner, Naga Thunder, Hawk, Pot Ghost, Hop Chili
              if (r > 0.68) monsterType = 'hot_runner';
              else if (r > 0.44) monsterType = 'naga_thunder';
              else if (r > 0.25) monsterType = 'hawk';
              else if (r > 0.12) monsterType = 'pot_ghost';
              else monsterType = 'hop_chili';
            } else if (g.spicyTier === 2) {
              // Tier 2: Hawk, Pot Ghost, Coconut, Hop Chili
              if (r > 0.65) monsterType = 'hawk';
              else if (r > 0.40) monsterType = 'pot_ghost';
              else if (r > 0.20) monsterType = 'coconut';
              else monsterType = 'hop_chili';
            } else {
              // Tier 1: Hop Chili, Coconut
              if (r > 0.45) monsterType = 'hop_chili';
              else monsterType = 'coconut';
            }

            const isFlying = monsterType === 'hawk';
            const isSkyFalling = monsterType === 'giant_mortar';
            const isThunder = monsterType === 'naga_thunder';

            const monY = isFlying ? g.groundY - 130 : (isSkyFalling ? -40 : g.groundY);
            const monW = isSkyFalling ? 52 : (isThunder ? 24 : (monsterType === 'hawk' ? 38 : (monsterType === 'hot_runner' ? 36 : (monsterType === 'coconut' ? 28 : 36))));
            const monH = isSkyFalling ? 52 : (isThunder ? g.groundY : (monsterType === 'hawk' ? 34 : (monsterType === 'hot_runner' ? 40 : (monsterType === 'coconut' ? 28 : 36))));
            const speedMul = monsterType === 'hot_runner' ? 1.45 : (monsterType === 'coconut' ? 1.35 : (monsterType === 'hawk' ? 1.2 : 1.0));

            g.monsters.push({
              x: WORLD_W + 30,
              y: monY,
              vy: isSkyFalling ? 4.0 : 0,
              type: monsterType,
              width: monW,
              height: monH,
              speedMultiplier: speedMul,
              animPhase: Math.random() * Math.PI * 2,
              timer: 0,
              isTelegraph: isThunder
            });

            // Combo spawn in Tier 3 & 4: Ground obstacle followed closely by an aerial hawk
            if (g.spicyTier >= 3 && !isFlying && !isSkyFalling && !isThunder && Math.random() < 0.28) {
              g.monsters.push({
                x: WORLD_W + 150,
                y: g.groundY - 130,
                vy: 0,
                type: 'hawk',
                width: 38,
                height: 34,
                speedMultiplier: 1.2,
                animPhase: Math.random() * Math.PI * 2,
                timer: 0,
                isTelegraph: false
              });
            }
          } else {
            // Food / Power-up Item
            // Recipe-gated satow: Only spawn satow if the player hasn't already collected one for the current pot!
            const needSatow = !g.potIngredients.satow;
            const r = Math.random();
            let foodType = 'fish';
            if (g.spicyTier === 4 && r > 0.88) {
              foodType = 'golden_mortar';
            } else if (needSatow && r > 0.55) {
              foodType = 'satow';
            } else if (r > 0.28) {
              foodType = 'fish';
            } else {
              foodType = 'bamboo';
            }

            // Multi-altitude vertical spawning (Low / Mid / High altitudes)
            const randH = Math.random();
            const itemY = foodType === 'golden_mortar' 
              ? g.groundY - 210 
              : (randH > 0.65 ? g.groundY - 170 : (randH > 0.35 ? g.groundY - 80 : g.groundY - 18));

            g.items.push({
              x: WORLD_W + 20,
              y: itemY,
              type: foodType,
              bobOffset: Math.random() * Math.PI * 2,
              size: foodType === 'golden_mortar' ? 36 : 28
            });
          }
        }
      }

      // 7. Update Interactive Elements (Satow Spring, Steam Jet)
      for (let idx = g.elements.length - 1; idx >= 0; idx--) {
        const elem = g.elements[idx];
        elem.x -= g.speed;

        if (elem.type === 'satow_spring') {
          if (elem.isCompressed) {
            elem.compressTimer -= dt;
            if (elem.compressTimer <= 0) elem.isCompressed = false;
          }

          // Cat lands on spring from above
          const catBottom = g.catY;
          const springTop = g.groundY - 24;
          if (
            g.catX + 24 > elem.x &&
            g.catX + 8 < elem.x + elem.width &&
            catBottom >= springTop &&
            catBottom <= g.groundY + 8 &&
            g.catVy >= 0
          ) {
            g.catVy = -22.5; // Mega spring launch high into the upper vertical sky!
            g.isGrounded = false;
            g.jumpCount = 1;
            elem.isCompressed = true;
            elem.compressTimer = 0.25;
            g.scaleX = 0.7;
            g.scaleY = 1.4;
            sfx('spring');

            const springPts = g.feverTimer > 0 ? 2 : 1;
            g.score += springPts;
            setScore(g.score);

            g.floatingTexts.push({
              x: elem.x,
              y: springTop - 15,
              text: `+${springPts}`,
              color: '#22c55e',
              life: 1.0
            });

            for (let p = 0; p < 8; p++) {
              g.particles.push({
                x: elem.x + 18,
                y: springTop + 4,
                vx: (Math.random() - 0.5) * 4,
                vy: -Math.random() * 4 - 1,
                size: 3,
                color: '#86efac',
                life: 0.6
              });
            }
          }
        } else if (elem.type === 'steam_jet') {
          elem.cycleTimer = (elem.cycleTimer || 0) + dt;
          const cycle = elem.cycleTimer % 3.0;
          elem.isBursting = cycle > 1.8;

          // Steam hazard collision
          if (elem.isBursting) {
            const catBox = { left: g.catX + 8, right: g.catX + 24, top: g.catY - 24, bottom: g.catY };
            const steamBox = { left: elem.x + 6, right: elem.x + 22, top: g.groundY - 75, bottom: g.groundY };

            if (
              catBox.right > steamBox.left &&
              catBox.left < steamBox.right &&
              catBox.bottom > steamBox.top &&
              catBox.top < steamBox.bottom
            ) {
              if (g.godModeTimer > 0) {
                // Dissipate steam safely in God Mode
                elem.isBursting = false;
                g.score += 1;
                setScore(g.score);
                g.floatingTexts.push({
                  x: elem.x,
                  y: g.groundY - 40,
                  text: '+1',
                  color: '#38bdf8',
                  life: 0.9
                });
              } else {
                // Scalded by steam -> Game Over
                crash();
                return;
              }
            }
          }
        }
      }
      g.elements = g.elements.filter(e => e.x > -50);

      // 8. Update Collectible Items (With Magnetic Pull)
      for (let idx = g.items.length - 1; idx >= 0; idx--) {
        const item = g.items[idx];
        item.x -= g.speed;
        const bob = Math.sin(g.frame * 0.1 + (item.bobOffset || 0)) * 4;
        const currentItemY = item.y + bob;

        const distCatX = g.catX + 16 - (item.x + item.size / 2);
        const distCatY = g.catY - 14 - (currentItemY + item.size / 2);
        const dist = Math.hypot(distCatX, distCatY);
        if (dist < g.magnetRadius) {
          const pullSpeed = g.charId === 'khao_lam' ? 0.38 : 0.24;
          item.x += distCatX * pullSpeed;
          item.y += distCatY * pullSpeed;
        }

        const catBox = { left: g.catX + 4, right: g.catX + 28, top: g.catY - 24, bottom: g.catY };
        const itemBox = { left: item.x, right: item.x + item.size, top: currentItemY, bottom: currentItemY + item.size };

        if (
          catBox.right > itemBox.left &&
          catBox.left < itemBox.right &&
          catBox.bottom > itemBox.top &&
          catBox.top < itemBox.bottom
        ) {
          g.items.splice(idx, 1);

          // Secret Item: Golden Mortar
          if (item.type === 'golden_mortar') {
            g.score += 5;
            setScore(g.score);
            g.happiness = 100;
            g.feverTimer = 10.0;
            setIsFever(true);
            sfx('golden_mortar');
            confetti({ particleCount: 90, spread: 80, origin: { y: 0.5 }, disableForReducedMotion: true });

            g.floatingTexts.push({
              x: g.catX + 10,
              y: g.catY - 48,
              text: '+5',
              color: '#facc15',
              life: 1.5
            });
            continue;
          }

          const basePts = 1;
          const pts = g.feverTimer > 0 ? basePts * 2 : basePts;
          g.score += pts;
          setScore(g.score);

          const happyAdd = item.type === 'satow' ? 25 : (item.type === 'fish' ? 12 : 16);
          g.happiness = Math.min(100, g.happiness + happyAdd);

          if (item.type === 'satow') {
            g.godModeTimer = g.godModeDuration;
            sfx('god_mode');
            g.floatingTexts.push({
              x: g.catX + 10,
              y: g.catY - 42,
              text: 'BOOST!',
              color: '#16a34a',
              life: 1.2
            });
          } else {
            sfx('collect');
          }

          // Synchronous engine-side pot ingredient update
          g.potIngredients[item.type] = (g.potIngredients[item.type] || 0) + 1;
          let potCompleted = false;
          if (g.potIngredients.fish >= 1 && g.potIngredients.satow >= 1 && g.potIngredients.bamboo >= 1) {
            g.potIngredients.fish -= 1;
            g.potIngredients.satow -= 1;
            g.potIngredients.bamboo -= 1;
            potCompleted = true;
          }

          setPot({ ...g.potIngredients });

          if (potCompleted) {
            const potBonus = g.feverTimer > 0 ? 5 : 3;
            g.score += potBonus;
            setScore(g.score);

            g.happiness = Math.min(100, g.happiness + 35);

            sfx('pot_complete');

            g.floatingTexts.push({
              x: g.catX + 16,
              y: g.catY - 32,
              text: `POT +${potBonus}`,
              color: '#ea580c',
              life: 1.2
            });
          }

          for (let p = 0; p < 6; p++) {
            g.particles.push({
              x: item.x + 14,
              y: currentItemY + 14,
              vx: (Math.random() - 0.5) * 3.5,
              vy: (Math.random() - 0.5) * 3.5,
              size: Math.random() * 4 + 2,
              color: item.type === 'satow' ? '#22c55e' : (item.type === 'fish' ? '#38bdf8' : '#f59e0b'),
              life: 0.8
            });
          }
        }
      }
      g.items = g.items.filter(i => i.x > -40);

      // 9. Update Enemy Hazards (7 Types)
      for (let idx = g.monsters.length - 1; idx >= 0; idx--) {
        const mon = g.monsters[idx];
        mon.x -= g.speed * (mon.speedMultiplier || 1.0);
        mon.timer = (mon.timer || 0) + dt;

        let monY = mon.y;
        if (mon.type === 'hop_chili') {
          monY = mon.y - Math.abs(Math.sin(g.frame * 0.12 + (mon.animPhase || 0))) * 24;
        } else if (mon.type === 'hawk') {
          monY = mon.y + Math.sin(g.frame * 0.09 + (mon.animPhase || 0)) * 10;
        } else if (mon.type === 'giant_mortar') {
          if (mon.y < g.groundY) {
            mon.vy += 35 * dt;
            mon.y += mon.vy;
            if (mon.y >= g.groundY) {
              mon.y = g.groundY;
              mon.vy = 0;
              g.hitShakeTimer = 0.2;
              sfx('mortar_smash');
              // Ground shock dust
              for (let p = 0; p < 10; p++) {
                g.particles.push({
                  x: mon.x + 26 + (Math.random() - 0.5) * 30,
                  y: g.groundY + 2,
                  vx: (Math.random() - 0.5) * 4,
                  vy: -Math.random() * 2,
                  size: 3,
                  color: '#94a3b8',
                  life: 0.6
                });
              }
            }
          }
          monY = mon.y;
        } else if (mon.type === 'naga_thunder') {
          if (mon.timer >= 0.8 && mon.isTelegraph) {
            mon.isTelegraph = false;
            sfx('thunder');
          }
          if (mon.timer > 1.1) {
            g.monsters.splice(idx, 1);
            continue;
          }
        }

        // Ember smoke behind hot runner
        if (mon.type === 'hot_runner' && Math.random() > 0.4) {
          g.particles.push({
            x: mon.x + 22,
            y: monY - 24,
            vx: Math.random() * 2 + 1,
            vy: -Math.random() * 2 - 0.5,
            size: Math.random() * 3 + 2,
            color: Math.random() > 0.5 ? '#f97316' : '#ef4444',
            life: 0.6
          });
        }

        // Spicy chili fire embers trailing behind Ground & Aerial Chili Devils
        if ((mon.type === 'hop_chili' || mon.type === 'hawk') && Math.random() > 0.48) {
          const tailX = mon.x + (mon.type === 'hawk' ? 6 : 8);
          const tailY = monY - (mon.type === 'hawk' ? 14 : 10);
          g.particles.push({
            x: tailX + (Math.random() - 0.5) * 4,
            y: tailY + (Math.random() - 0.5) * 4,
            vx: Math.random() * 1.5 + 0.8,
            vy: -Math.random() * 1.2 - 0.3,
            size: Math.random() * 2.5 + 1.5,
            color: Math.random() > 0.4 ? '#ef4444' : (Math.random() > 0.5 ? '#f97316' : '#facc15'),
            life: 0.55
          });
        }

        // Collision Check
        const catBox = { left: g.catX + 8, right: g.catX + 24, top: g.catY - 22, bottom: g.catY - 2 };
        let monBox = { 
          left: mon.x + 4, 
          right: mon.x + mon.width - 4, 
          top: monY - mon.height + 4, 
          bottom: monY 
        };

        if (mon.type === 'naga_thunder') {
          if (mon.isTelegraph) continue; // Safe during warning telegraph
          monBox = { left: mon.x - 12, right: mon.x + 12, top: -WORLD_H, bottom: g.groundY }; // reaches the top of any screen
        }

        if (
          catBox.right > monBox.left &&
          catBox.left < monBox.right &&
          catBox.bottom > monBox.top &&
          catBox.top < monBox.bottom
        ) {
          // IF IN GOD MODE: SMASH ENEMY!
          if (g.godModeTimer > 0) {
            const isGiant = mon.type === 'giant_mortar';
            sfx(isGiant ? 'mortar_smash' : 'smash');
            g.monsters.splice(idx, 1);
            const smashPts = isGiant ? 2 : 1;
            g.score += smashPts;
            setScore(g.score);

            g.floatingTexts.push({
              x: mon.x,
              y: monY - 30,
              text: `+${smashPts}`,
              color: '#facc15',
              life: 1.1
            });

            const isChili = mon.type === 'hop_chili' || mon.type === 'hawk';
            for (let p = 0; p < (isGiant ? 20 : 14); p++) {
              g.particles.push({
                x: mon.x + mon.width / 2,
                y: monY - mon.height / 2,
                vx: (Math.random() - 0.5) * 7,
                vy: (Math.random() - 0.5) * 7,
                size: Math.random() * 4 + 2,
                color: isChili 
                  ? (p % 3 === 0 ? '#16a34a' : (p % 2 === 0 ? '#ef4444' : '#facc15'))
                  : (isGiant ? '#64748b' : '#facc15'),
                life: 0.8
              });
            }
            continue;
          }

          // Otherwise: Player is hit -> Game Over
          crash();
          return;
        }
      }
      g.monsters = g.monsters.filter(m => m.x > -60);

      fadeEffects();
    };

    let last = null;
    let carry = 0;
    let raf = requestAnimationFrame(function loop(now) {
      const taken = takeSteps(carry, last === null ? STEP_MS : now - last);
      last = now;
      carry = taken.carry;
      for (let i = 0; i < taken.steps; i++) step();
      draw();
      raf = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(raf);
  }, [stage, phase, running, draw, jump, setScore, finish]);

  // Start screen: the chosen character strolls just above the sheet
  useEffect(() => {
    if (!stage || phase !== 'idle') return undefined;
    const g = createWorld(CHARACTERS[charId], { catX: WORLD_W / 2 - 24, distanceRun: gameRef.current.distanceRun });
    gameRef.current = g;
    const still = prefersReducedMotion();
    let raf = requestAnimationFrame(function loop() {
      g.frame++;
      g.distanceRun += still ? 0 : 1.4;
      g.view = stage.stageH - (sheetRef.current * WORLD_W) / stage.width - 36 - GROUND_Y;
      draw();
      if (!still || g.frame < 10) raf = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(raf);
  }, [stage, phase, charId, draw]);

  // Resizing clears the canvas; repaint the held frame while nothing is running
  useEffect(() => {
    if (!stage || phase === 'idle' || running) return;
    gameRef.current.view = stage.top;
    draw();
  }, [stage, phase, running, draw]);

  const selectChar = (id) => {
    setCharId(id);
    sfx('char_select');
  };

  const nextTrack = () => {
    const index = BGM_TRACKS.findIndex((t) => t.id === trackId);
    setTrackId(BGM_TRACKS[(index + 1) % BGM_TRACKS.length].id);
    sfx('ui_click');
  };

  const char = CHARACTERS[charId];
  const onSheetHeight = useCallback((height) => {
    sheetRef.current = height;
  }, []);

  const characterPicker = (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-5 gap-2">
        {Object.values(CHARACTERS).map((c) => {
          const selected = c.id === charId;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => selectChar(c.id)}
              aria-pressed={selected}
              aria-label={`${c.shortName} ${c.trait}`}
              className={`flex min-h-14 items-center justify-center rounded-2xl border-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-plum)] ${
                selected
                  ? 'bg-[var(--brand-plum)] border-[var(--charcoal)]'
                  : 'bg-[var(--color-paper-2)] border-transparent hover:border-[var(--charcoal)]'
              }`}
            >
              <PixelCharAvatar charId={c.id} animate={selected} />
            </button>
          );
        })}
      </div>
      <p className="text-base leading-normal text-center">
        <span className="font-bold">{char.shortName}</span> {char.trait}
      </p>
    </div>
  );

  const potHud = (
    <div className="flex flex-col items-end gap-2">
      <div className="flex min-h-12 items-center gap-1 rounded-2xl border-2 border-[var(--charcoal)] bg-[var(--cream)] px-2">
        {POT_ITEMS.map((id) => (
          <PixelSprite key={id} image={taiPlaRenderer.sprites[id]} className={pot[id] > 0 ? '' : 'opacity-25'} />
        ))}
      </div>
      {isFever && (
        <span className="rounded-2xl border-2 border-[var(--charcoal)] bg-[var(--brand-plum)] px-3 py-1 text-base font-bold leading-normal text-[var(--cream)]">
          แต้มคูณ 2
        </span>
      )}
    </div>
  );

  return (
    <ArcadeShell
      shellRef={shellRef}
      stage={stage}
      onPress={() => {
        if (running) jump();
      }}
      overlay={
        <ArcadeOverlay
          run={run}
          title="TAI-PLA RUN"
          tagline="วิ่งเก็บวัตถุดิบริมโขง"
          howTo={HOW_TO.map((row) => ({ text: row.text, art: <HowToArt kind={row.art} charId={charId} /> }))}
          startExtras={characterPicker}
          hud={potHud}
          pauseExtras={
            <ArcadeButton kind="outline" className="col-span-2" onClick={nextTrack}>
              เพลง: {BGM_TRACKS.find((t) => t.id === trackId).title}
            </ArcadeButton>
          }
          menuLabel="เปลี่ยนตัวละคร"
          stats={stats}
          onQuit={onBackToHub}
          onSheetHeight={onSheetHeight}
        />
      }
    >
      <canvas
        ref={canvasRef}
        width={WORLD_W}
        height={stage?.stageH || WORLD_H}
        className="block h-full w-full"
        style={{ imageRendering: 'pixelated' }}
      />
    </ArcadeShell>
  );
}
