/**
 * FlappyCatGame.jsx
 * Flappy Cat: tap to fly between the sataw pods. Phaser draws the world (game/scenes);
 * the screens around it are the same ones Tai-Pla Run uses (game/ui/ArcadeScreens).
 */
import React, { useCallback, useEffect, useRef } from 'react';
import Phaser from 'phaser';
import { getGameConfig } from './game/FlappyCatConfig';
import { WORLD_H, WORLD_W } from './game/scenes/world';
import { getFlappySprites } from './game/utils/flappySprites';
import { pixelSound } from './game/utils/pixelSoundEngine';
import { useStage } from './game/ui/useStage';
import { useArcadeRun } from './game/ui/useArcadeRun';
import { ArcadeOverlay, ArcadeShell, PixelSprite } from './game/ui/ArcadeScreens';

// On the start screen the river meets the top of the sheet, and the title takes this many px above
const MENU_WATERLINE = 600;
const TITLE_PX = 132;

function howToRows() {
  const s = getFlappySprites();
  return [
    { text: 'แตะจอเพื่อกระพือปีก', art: <PixelSprite image={s.cat_sheet} crop={[0, 0, 48, 48]} className="-my-2" /> },
    { text: 'ลอดฝักสะตอ ช่องละ 1 แต้ม', art: <PixelSprite image={s.satow_pod} crop={[0, 0, 64, 36]} /> },
    { text: 'เก็บเม็ดสะตอ บินทะลุได้ชั่วครู่', art: <PixelSprite image={s.satow_bean} scale={1.5} /> },
    { text: 'หลบมีดและอย่าตกน้ำ', art: <PixelSprite image={s.kitchen_knife} /> }
  ];
}

export default function FlappyCatGame({ onClaimScore, onBackToHub, stats, locked = false, musicOff = false }) {
  const { shellRef, stage } = useStage(WORLD_W, WORLD_H);
  const mountRef = useRef(null);
  const gameRef = useRef(null);
  const stageRef = useRef(null);
  const sheetRef = useRef(0);
  const readyRef = useRef(false);
  const startWhenReadyRef = useRef(false);

  const flap = useCallback(() => {
    gameRef.current?.scene.getScene('PlayScene')?.flap();
  }, []);

  const begin = useCallback(() => {
    pixelSound.play('meow');
    const game = gameRef.current;
    if (!game || !readyRef.current) {
      startWhenReadyRef.current = true;
      return;
    }
    game.scene.stop('MenuScene');
    game.scene.start('PlayScene');
  }, []);

  const run = useArcadeRun({ bestKey: 'flappy_high_score', locked, onClaimScore, onAction: flap, onStart: begin });
  const { phase, pause, running, soundOn, setScore, finish } = run;

  // Tells the scenes how the world sits on the stage, on the start screen and in play
  const placeWorld = useCallback(() => {
    const game = gameRef.current;
    const current = stageRef.current;
    if (!game || !current) return;
    const scale = current.width / WORLD_W;
    const visible = current.stageH - sheetRef.current / scale;
    const view = Math.round(visible - MENU_WATERLINE);
    game.registry.set('view', current.top);
    game.registry.set('menu', { view, catY: (TITLE_PX / scale + visible) / 2 - view });
  }, []);

  const onSheetHeight = useCallback(
    (height) => {
      sheetRef.current = height;
      placeWorld();
    },
    [placeWorld]
  );

  const hasStage = !!stage;
  useEffect(() => {
    if (!hasStage || !mountRef.current) return undefined;
    const game = new Phaser.Game(getGameConfig(mountRef.current, stageRef.current?.stageH || WORLD_H));
    gameRef.current = game;
    game.registry.set('still', window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    placeWorld();

    game.events.on('arcade:score', setScore);
    game.events.on('arcade:over', finish);
    game.events.on('arcade:hit', () => game.sound.stopByKey('bgm'));
    game.events.once('arcade:ready', () => {
      readyRef.current = true;
      if (startWhenReadyRef.current) {
        startWhenReadyRef.current = false;
        begin();
      }
    });

    return () => {
      readyRef.current = false;
      gameRef.current = null;
      game.destroy(true);
    };
  }, [hasStage, placeWorld, setScore, finish, begin]);

  // Keep Phaser's canvas the shape of the stage
  useEffect(() => {
    stageRef.current = stage;
    const game = gameRef.current;
    if (!game || !stage) return;
    if (game.isBooted && game.scale.height !== stage.stageH) game.scale.resize(WORLD_W, stage.stageH);
    placeWorld();
  }, [stage, placeWorld]);

  useEffect(() => {
    const game = gameRef.current;
    if (!game || phase !== 'playing') return;
    if (pause === 'off') game.scene.resume('PlayScene');
    else game.scene.pause('PlayScene');
  }, [phase, pause]);

  const musicOn = running && soundOn && !musicOff;
  useEffect(() => {
    const game = gameRef.current;
    if (!game || !musicOn) return undefined;
    const play = () => {
      if (!game.cache.audio.exists('bgm')) return;
      const bgm = game.sound.get('bgm') || game.sound.add('bgm', { loop: true, volume: 0.25 });
      if (bgm.isPaused) bgm.resume();
      else if (!bgm.isPlaying) bgm.play();
    };
    play();
    game.events.on('arcade:sounds', play);
    return () => {
      game.events?.off('arcade:sounds', play);
      if (gameRef.current === game) game.sound.get('bgm')?.pause();
    };
  }, [musicOn]);

  return (
    <ArcadeShell
      shellRef={shellRef}
      stage={stage}
      onPress={() => {
        if (running) flap();
      }}
      overlay={
        <ArcadeOverlay
          run={run}
          title="FLAPPY CAT"
          tagline="บินลอดฝักสะตอ"
          howTo={howToRows()}
          stats={stats}
          onQuit={onBackToHub}
          onSheetHeight={onSheetHeight}
        />
      }
    >
      <div
        ref={mountRef}
        className="absolute inset-0 [&>canvas]:!block [&>canvas]:!h-full [&>canvas]:!w-full"
        style={{ imageRendering: 'pixelated' }}
      />
    </ArcadeShell>
  );
}
