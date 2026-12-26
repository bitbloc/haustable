/**
 * ArcadeScreens.jsx
 * Every screen around the games: start, HUD, pause, countdown and game over.
 * Both games share these, so they start, stop and end the same way.
 */
import React, { useEffect, useRef, useState } from 'react';
import { getArcadeRank } from '../utils/pixelSoundEngine';
import { getRunRewards } from '../utils/arcadeRewards';
import { PixelNumber } from './PixelNumber';
import { isBrowserFullscreen, onFullscreenChange, toggleBrowserFullscreen } from '../utils/arcadeFullscreenHelper';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-plum)]';
const PRESS = 'cursor-pointer transition-transform duration-150 ease-out active:scale-[0.98] motion-reduce:transition-none';
const OUTLINED = { WebkitTextStroke: '6px var(--charcoal)', paintOrder: 'stroke fill' };

const BUTTON_KINDS = {
  primary: 'bg-[var(--action-primary)] text-[var(--cream)] border-[var(--charcoal)] hover:bg-[var(--action-primary-hover)]',
  secondary: 'bg-[var(--brand-plum)] text-[var(--cream)] border-[var(--charcoal)] hover:bg-[var(--brand-plum-2)]',
  outline: 'bg-transparent text-[var(--charcoal)] border-[var(--charcoal)] hover:bg-[var(--color-paper-2)]'
};

export function ArcadeButton({ kind = 'primary', big = false, className = '', ...props }) {
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center rounded-2xl border-2 px-4 font-sans font-bold leading-normal whitespace-nowrap disabled:opacity-60 disabled:cursor-default ${
        big ? 'min-h-14 text-lg' : 'min-h-12 text-base'
      } ${BUTTON_KINDS[kind]} ${PRESS} ${FOCUS} ${className}`}
      {...props}
    />
  );
}

/** One sprite (or one crop of a sheet) at its own size, so its pixels stay square. */
export function PixelSprite({ image, crop = null, scale = 1, className = '' }) {
  const ref = useRef(null);
  const [sx, sy, w, h] = crop || [0, 0, image?.width || 1, image?.height || 1];

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !image) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(image, sx, sy, w, h, 0, 0, w, h);
  }, [image, sx, sy, w, h]);

  return (
    <canvas
      ref={ref}
      width={w}
      height={h}
      aria-hidden="true"
      className={`block shrink-0 ${className}`}
      style={{ width: w * scale, height: h * scale, imageRendering: 'pixelated' }}
    />
  );
}

/** Full-screen shell. The stage fills a phone and sits in a frame on wider screens. */
export function ArcadeShell({ shellRef, stage, onPress, children, overlay }) {
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // A phone held sideways leaves too narrow a stage for the menus: let them use the screen
  const narrow = stage && stage.width < 320;

  return (
    <div
      ref={shellRef}
      onPointerDown={onPress}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed inset-0 z-50 h-[100dvh] bg-[var(--brand-plum)] text-[var(--charcoal)] font-sans select-none overflow-hidden touch-none flex items-center justify-center"
      style={{ WebkitTapHighlightColor: 'transparent', WebkitTouchCallout: 'none' }}
    >
      <div
        className={`relative overflow-hidden shrink-0 ${
          stage?.framed ? 'box-content rounded-3xl border-2 border-[var(--charcoal)]' : ''
        }`}
        style={stage ? { width: stage.width, height: stage.height } : { width: '100%', height: '100%' }}
      >
        {children}
        {stage && !narrow && overlay}
      </div>
      {narrow && (
        <div className="absolute inset-y-0 left-1/2 w-full max-w-[440px] -translate-x-1/2 pointer-events-none">{overlay}</div>
      )}
    </div>
  );
}

export function GameLoading({ title }) {
  return (
    <div
      className="fixed inset-0 z-50 h-[100dvh] bg-[var(--brand-plum)] text-[var(--cream)] flex flex-col items-center justify-center gap-2 font-sans"
      role="status"
    >
      <span className="font-pixel text-4xl font-medium">{title}</span>
      <span className="text-base leading-relaxed text-[var(--on-plum-2)]">กำลังเปิดเกม</span>
    </div>
  );
}

function HudButton({ className = '', ...props }) {
  return (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      className={`pointer-events-auto min-h-12 px-4 rounded-2xl border-2 border-[var(--charcoal)] bg-[var(--cream)] text-[var(--charcoal)] text-base font-bold leading-normal whitespace-nowrap ${PRESS} ${FOCUS} ${className}`}
      {...props}
    />
  );
}

const canFullscreen = () =>
  typeof document !== 'undefined' && !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

function FullscreenButton() {
  const [full, setFull] = useState(isBrowserFullscreen());
  useEffect(() => onFullscreenChange(setFull), []);
  if (!canFullscreen()) return null;
  return (
    <ArcadeButton kind="outline" onClick={() => toggleBrowserFullscreen(document.documentElement)}>
      {full ? 'ออกจากเต็มจอ' : 'เต็มจอ'}
    </ArcadeButton>
  );
}

const soundLabel = (on) => (on ? 'เสียงเปิดอยู่' : 'เสียงปิดอยู่');

function Sheet({ children, label, sheetRef = null, animate = false }) {
  return (
    <div
      ref={sheetRef}
      role="dialog"
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      className={`pointer-events-auto mx-auto w-full max-w-[440px] max-h-full overflow-y-auto touch-pan-y rounded-3xl border-2 border-[var(--charcoal)] bg-[var(--cream)] p-4 sm:p-5 flex flex-col gap-4 ${
        animate ? 'sheet-fade' : ''
      }`}
    >
      {children}
    </div>
  );
}

/** Title over the scene, how to play and the start button in a sheet at the bottom. */
function StartScreen({ title, tagline, best, howTo, extras, onStart, onQuit, soundOn, onToggleSound, onSheetHeight }) {
  const sheetRef = useRef(null);

  // The scene moves up so the character stands above the sheet, not behind it
  useEffect(() => {
    const el = sheetRef.current;
    if (!el || !onSheetHeight) return undefined;
    const report = () => onSheetHeight(el.offsetHeight + 16);
    report();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onSheetHeight]);

  return (
    <div className="absolute inset-0 z-20 flex flex-col justify-between gap-3 p-3 sm:p-4 pointer-events-none">
      <div className="flex shrink-0 flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <HudButton onClick={onQuit}>กลับ</HudButton>
          <HudButton onClick={onToggleSound} aria-pressed={soundOn}>
            {soundLabel(soundOn)}
          </HudButton>
        </div>
        <h1 className="font-pixel text-5xl font-normal leading-none text-center text-[var(--cream)]" style={OUTLINED}>
          {title}
        </h1>
      </div>

      <Sheet sheetRef={sheetRef} label={title}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-lg font-bold leading-normal">{tagline}</p>
          {best > 0 && (
            <p className="shrink-0 text-base leading-normal text-[var(--color-muted)]">
              สถิติ <span className="font-mono font-medium text-[var(--charcoal)]">{best}</span>
            </p>
          )}
        </div>
        {extras}
        <ul className="flex flex-col gap-2">
          {howTo.map((row) => (
            <li key={row.text} className="flex items-center gap-3 text-base leading-normal">
              <span className="flex w-24 shrink-0 items-center justify-center gap-1">{row.art}</span>
              <span>{row.text}</span>
            </li>
          ))}
        </ul>
        <ArcadeButton big onClick={onStart} className="w-full shrink-0">
          เริ่มเล่น
        </ArcadeButton>
      </Sheet>
    </div>
  );
}

/** Pause on the left, score in the middle, whatever the game tracks on the right. */
function PlayHud({ score, onPause, children }) {
  return (
    <div className="absolute inset-x-0 top-0 z-20 grid grid-cols-[1fr_auto_1fr] items-start gap-2 p-3 sm:p-4 pointer-events-none">
      <div>
        <HudButton
          onClick={(e) => {
            e.currentTarget.blur();
            onPause();
          }}
        >
          พัก
        </HudButton>
      </div>
      <PixelNumber value={score} pixel={5} outlined className="text-[var(--cream)]" />
      <div className="flex justify-end">{children}</div>
    </div>
  );
}

function PauseScreen({ run, onQuit, extras }) {
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-[var(--color-veil)] p-3 sm:p-4 pointer-events-auto">
      <Sheet label="พักเกม" animate>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-2xl leading-normal">พักเกม</h2>
          <p className="text-base leading-normal text-[var(--color-muted)]">
            ตอนนี้ <span className="font-mono font-medium text-[var(--charcoal)]">{run.score}</span> แต้ม
          </p>
        </div>
        <ArcadeButton big onClick={run.resume} className="w-full" autoFocus>
          เล่นต่อ
        </ArcadeButton>
        <div className="grid grid-cols-2 gap-2">
          <ArcadeButton kind="outline" onClick={run.toggleSound} aria-pressed={run.soundOn}>
            {soundLabel(run.soundOn)}
          </ArcadeButton>
          <FullscreenButton />
          {extras}
          <ArcadeButton kind="outline" onClick={run.start}>
            เริ่มใหม่
          </ArcadeButton>
          <ArcadeButton kind="outline" onClick={onQuit}>
            ออกจากเกม
          </ArcadeButton>
        </div>
      </Sheet>
    </div>
  );
}

function GameOverScreen({ run, stats, onQuit, menuLabel }) {
  const { score, best, isNewBest, saved } = run;
  const rank = getArcadeRank(score);
  const { earned: claimable, next } = getRunRewards(score, stats);
  const earned = saved ? '' : claimable;

  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-[var(--color-veil)] p-3 sm:p-4 pointer-events-auto">
      <Sheet label="จบเกม" animate>
        <div className="flex flex-col items-center text-center">
          <h2 className="font-display text-2xl leading-normal">{isNewBest ? 'สถิติใหม่ของคุณ' : 'จบเกม'}</h2>
          <PixelNumber value={score} pixel={8} className="my-3" />
          <p className="text-base leading-normal text-[var(--color-muted)]">
            ระดับ <span className="font-mono font-medium">{rank.rank}</span> {rank.titleTh}
          </p>
          {!isNewBest && best > 0 && (
            <p className="text-base leading-normal text-[var(--color-muted)]">
              สถิติเดือนนี้ <span className="font-mono font-medium">{best}</span>
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2 rounded-2xl bg-[var(--color-paper-2)] p-4 text-base leading-normal empty:hidden">
          {earned && <p className="font-bold">คะแนนนี้รับได้ {earned}</p>}
          {next ? (
            <>
              <p>
                อีก <span className="font-mono font-medium">{next.left}</span> แต้ม {next.gives}
              </p>
              <div
                className="h-3 overflow-hidden rounded-full border-2 border-[var(--charcoal)] bg-[var(--cream)]"
                aria-hidden="true"
              >
                <div className="h-full bg-[var(--brand-plum)]" style={{ width: `${Math.round(next.progress * 100)}%` }} />
              </div>
            </>
          ) : (
            !claimable && <p>วันนี้รับรางวัลครบแล้ว เล่นต่อเพื่อขึ้นอันดับได้</p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <ArcadeButton big onClick={run.start} disabled={!run.ready} className="w-full">
            เล่นอีกครั้ง
          </ArcadeButton>
          {score > 0 && (
            <ArcadeButton kind={saved ? 'outline' : 'secondary'} onClick={run.save} disabled={saved} className="w-full">
              {saved ? 'บันทึกคะแนนแล้ว' : earned ? 'บันทึกคะแนนและรับรางวัล' : 'บันทึกคะแนนขึ้นอันดับ'}
            </ArcadeButton>
          )}
          <div className={`grid gap-2 ${menuLabel ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {menuLabel && (
              <ArcadeButton kind="outline" onClick={run.toMenu}>
                {menuLabel}
              </ArcadeButton>
            )}
            <ArcadeButton kind="outline" onClick={onQuit}>
              ออกจากเกม
            </ArcadeButton>
          </div>
        </div>
      </Sheet>
    </div>
  );
}

/** Picks the right screen for where the run is. `run` comes from useArcadeRun. */
export function ArcadeOverlay({ run, title, tagline, howTo, startExtras, hud, pauseExtras, menuLabel, stats, onQuit, onSheetHeight }) {
  if (run.phase === 'idle') {
    return (
      <StartScreen
        title={title}
        tagline={tagline}
        best={run.best}
        howTo={howTo}
        extras={startExtras}
        onStart={run.start}
        onQuit={onQuit}
        soundOn={run.soundOn}
        onToggleSound={run.toggleSound}
        onSheetHeight={onSheetHeight}
      />
    );
  }

  if (run.phase === 'over') {
    return <GameOverScreen run={run} stats={stats} onQuit={onQuit} menuLabel={menuLabel} />;
  }

  return (
    <>
      <PlayHud score={run.score} onPause={run.openPause}>
        {hud}
      </PlayHud>
      {run.pause === 'counting' && (
        <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none" role="status">
          <PixelNumber value={run.count} pixel={14} outlined className="text-[var(--cream)]" />
        </div>
      )}
      {run.pause === 'menu' && <PauseScreen run={run} onQuit={onQuit} extras={pauseExtras} />}
    </>
  );
}
