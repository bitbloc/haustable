import { useCallback, useEffect, useRef, useState } from 'react';
import confetti from 'canvas-confetti';
import { pixelSound, syncMonthlyArcadeStorage } from '../utils/pixelSoundEngine';

const RESTART_GUARD_MS = 650;
const COUNT_MS = 550;

function readBest(key) {
  try {
    return parseInt(localStorage.getItem(key) || '0', 10) || 0;
  } catch {
    return 0;
  }
}

/**
 * The life of one run, the same for both games: start, pause, 3-2-1, game over, personal
 * best and sound. The game itself only reports its score and reacts to phase and pause.
 *
 * phase: 'idle' | 'playing' | 'over'
 * pause: 'off' | 'menu' | 'counting'
 */
export function useArcadeRun({ bestKey, locked = false, onClaimScore, onAction, onStart }) {
  const [phase, setPhase] = useState('idle');
  const [pause, setPause] = useState('off');
  const [count, setCount] = useState(0);
  const [score, setScore] = useState(0);
  const [best, setBest] = useState(() => {
    syncMonthlyArcadeStorage();
    return readBest(bestKey);
  });
  const [isNewBest, setIsNewBest] = useState(false);
  const [saved, setSaved] = useState(false);
  const [ready, setReady] = useState(true);
  const [soundOn, setSoundOn] = useState(() => pixelSound.isSoundEnabled());

  const start = useCallback(() => {
    setScore(0);
    setIsNewBest(false);
    setSaved(false);
    setPause('off');
    setPhase('playing');
    onStart();
  }, [onStart]);

  const openPause = useCallback(() => setPause('menu'), []);

  const resume = useCallback(() => {
    pixelSound.play('ui_click');
    setCount(3);
    setPause('counting');
  }, []);

  const finish = useCallback(
    (finalScore) => {
      const beaten = finalScore > readBest(bestKey);
      if (beaten) {
        try {
          localStorage.setItem(bestKey, String(finalScore));
        } catch {
          // Private mode: the best score just lasts for this visit
        }
        setBest(finalScore);
        confetti({ particleCount: 90, spread: 75, origin: { y: 0.6 }, disableForReducedMotion: true });
      }
      pixelSound.play('gameover');
      setScore(finalScore);
      setIsNewBest(beaten);
      setPause('off');
      setReady(false);
      setPhase('over');
    },
    [bestKey]
  );

  const toMenu = useCallback(() => {
    pixelSound.play('ui_click');
    setPause('off');
    setPhase('idle');
  }, []);

  const save = useCallback(() => {
    pixelSound.play('ui_click');
    onClaimScore?.(score, () => setSaved(true));
  }, [onClaimScore, score]);

  const toggleSound = useCallback(() => {
    const next = pixelSound.toggleSound();
    setSoundOn(next);
    if (next) pixelSound.play('ui_click');
  }, []);

  // The last panicked tap of a run must not start the next one
  useEffect(() => {
    if (phase !== 'over' || ready) return undefined;
    const id = setTimeout(() => setReady(true), RESTART_GUARD_MS);
    return () => clearTimeout(id);
  }, [phase, ready]);

  useEffect(() => {
    if (pause !== 'counting') return undefined;
    const id = setTimeout(() => {
      if (count <= 1) setPause('off');
      else setCount(count - 1);
    }, COUNT_MS);
    return () => clearTimeout(id);
  }, [pause, count]);

  // Leaving the app or taking a call pauses the run
  useEffect(() => {
    if (phase !== 'playing') return undefined;
    const onHide = () => {
      if (document.hidden) setPause('menu');
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [phase]);

  const keysRef = useRef(null);
  useEffect(() => {
    keysRef.current = () => {
      if (phase === 'playing') onAction();
      else if (phase === 'idle' || ready) start();
    };
  });

  useEffect(() => {
    if (locked) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Escape' || e.code === 'KeyP') {
        if (phase !== 'playing') return;
        if (pause === 'menu') resume();
        else openPause();
        return;
      }
      // A focused button or field keeps its own Space and Enter
      if (e.target instanceof Element && e.target.closest('input, textarea, select, button, a')) return;
      if (e.code !== 'Space' && e.code !== 'ArrowUp' && e.code !== 'Enter') return;
      e.preventDefault();
      if (!e.repeat && pause === 'off') keysRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [locked, phase, pause, resume, openPause]);

  return {
    phase,
    pause,
    count,
    score,
    best,
    isNewBest,
    saved,
    ready,
    soundOn,
    running: phase === 'playing' && pause === 'off',
    setScore,
    start,
    openPause,
    resume,
    finish,
    toMenu,
    save,
    toggleSound
  };
}
