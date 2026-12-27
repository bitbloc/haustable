/**
 * LofiLounge.jsx
 * The lo-fi room: the player state, the bar that stays while music plays, and the studio window.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { LofiEngine, LOFI_TRACKS } from './lofiEngine';
import ArcadePreview from '../ArcadePreview';
import { ArcadeButton } from '../game/ui/ArcadeScreens';

const MIXER = [
  { id: 'master', label: 'เสียงรวม' },
  { id: 'keys', label: 'เปียโนและเบส' },
  { id: 'drums', label: 'กลอง' },
  { id: 'ambience', label: 'เสียงบรรยากาศ' }
];

const SLEEP_OPTIONS = [0, 15, 30, 45];

/**
 * Owns the audio engine and all listening state. The lobby reads `playing`,
 * `track` and `chordName` and calls `toggle`.
 */
export function useLofi() {
  const engineRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [trackId, setTrackId] = useState(LOFI_TRACKS[0].id);
  const [chordName, setChordName] = useState('');
  const [volumes, setVolumes] = useState({ master: 0.8, keys: 0.8, drums: 0.7, ambience: 0.5 });
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepLeft, setSleepLeft] = useState(0);

  const getEngine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new LofiEngine();
      engineRef.current.onChord = (name) => setChordName(name);
    }
    return engineRef.current;
  }, []);

  useEffect(() => {
    return () => {
      if (engineRef.current) engineRef.current.dispose();
    };
  }, []);

  const play = useCallback(
    (id) => {
      const next = id || trackId;
      const engine = getEngine();
      Object.entries(volumes).forEach(([name, value]) => {
        engine.volumes[name] = value;
      });
      engine.applyVolumes(0);
      engine.start(next);
      setTrackId(next);
      setPlaying(true);
    },
    [getEngine, trackId, volumes]
  );

  const pause = useCallback(() => {
    if (engineRef.current) engineRef.current.stop();
    setPlaying(false);
    setChordName('');
  }, []);

  const toggle = useCallback(() => {
    if (playing) pause();
    else play();
  }, [playing, pause, play]);

  const nextTrack = useCallback(() => {
    const index = LOFI_TRACKS.findIndex((t) => t.id === trackId);
    play(LOFI_TRACKS[(index + 1) % LOFI_TRACKS.length].id);
  }, [trackId, play]);

  const setVolume = useCallback((name, value) => {
    setVolumes((prev) => ({ ...prev, [name]: value }));
    if (engineRef.current) engineRef.current.setVolume(name, value);
  }, []);

  // Sleep timer
  useEffect(() => {
    setSleepLeft(sleepMinutes * 60);
  }, [sleepMinutes]);

  useEffect(() => {
    if (!playing || sleepLeft <= 0) return undefined;
    const id = setTimeout(() => {
      if (sleepLeft <= 1) {
        pause();
        setSleepMinutes(0);
        toast.info('ครบเวลาที่ตั้งไว้ ปิดเพลงให้แล้ว');
      } else {
        setSleepLeft(sleepLeft - 1);
      }
    }, 1000);
    return () => clearTimeout(id);
  }, [playing, sleepLeft, pause]);

  const track = LOFI_TRACKS.find((t) => t.id === trackId) || LOFI_TRACKS[0];

  return {
    playing,
    track,
    trackId,
    chordName,
    volumes,
    sleepMinutes,
    sleepLeft,
    play,
    pause,
    toggle,
    nextTrack,
    setVolume,
    setSleepMinutes,
    getAnalyser: () => (engineRef.current ? engineRef.current.analyser : null)
  };
}

// Level bars driven by the real output signal
function LevelBars({ lofi, bars = 14, className = '' }) {
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const children = Array.from(el.children);
    const rest = () => children.forEach((child) => { child.style.transform = 'scaleY(0.12)'; });
    if (!lofi.playing || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rest();
      return undefined;
    }
    let raf = null;
    const data = new Uint8Array(32);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const analyser = lofi.getAnalyser();
      if (!analyser) return;
      analyser.getByteFrequencyData(data);
      children.forEach((child, i) => {
        const value = data[Math.min(31, Math.floor((i / bars) * 22))] / 255;
        child.style.transform = `scaleY(${Math.max(0.12, value).toFixed(2)})`;
      });
    };
    raf = requestAnimationFrame(draw);
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [lofi.playing, bars]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={ref} className={`flex items-stretch gap-1 ${className}`} aria-hidden="true">
      {Array.from({ length: bars }).map((_, i) => (
        <span key={i} className="flex-1 origin-bottom bg-[var(--on-plum-2)]" style={{ transform: 'scaleY(0.12)' }} />
      ))}
    </div>
  );
}

const DARK_BUTTON =
  'min-h-12 px-4 rounded-2xl border-2 border-[var(--dark-rule)] text-base font-bold leading-normal cursor-pointer transition-transform duration-150 ease-out hover:bg-[var(--charcoal-3)] active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cream)]';

export function LofiMiniPlayer({ lofi, onOpenStudio }) {
  if (!lofi.playing) return null;
  return (
    <div className="fixed bottom-4 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 items-center gap-3 rounded-3xl border-2 border-[var(--dark-rule)] bg-[var(--charcoal)] p-2 pl-4 text-[var(--cream)]">
      <LevelBars lofi={lofi} bars={4} className="h-6 w-6 shrink-0" />
      <button
        type="button"
        onClick={onOpenStudio}
        className="min-h-12 min-w-0 flex-1 cursor-pointer truncate text-left text-base font-bold leading-relaxed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cream)]"
      >
        {lofi.track.name}
      </button>
      <div className="flex shrink-0 items-center gap-2">
        <button type="button" onClick={lofi.nextTrack} className={DARK_BUTTON}>
          ถัดไป
        </button>
        <button type="button" onClick={lofi.pause} className={DARK_BUTTON}>
          พัก
        </button>
      </div>
    </div>
  );
}

// The site-wide slider is blue, so its parts are recoloured here
const SLIDER =
  'h-12 w-full cursor-pointer rounded-lg [&::-webkit-slider-thumb]:bg-[var(--brand-plum)]! [&::-moz-range-thumb]:bg-[var(--brand-plum)]! [&::-webkit-slider-runnable-track]:bg-[var(--color-rule)]! [&::-moz-range-track]:bg-[var(--color-rule)]! focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]';

const CHOICE =
  'rounded-2xl border-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-plum)]';
const CHOSEN = 'bg-[var(--brand-plum)] text-[var(--cream)] border-[var(--charcoal)]';
const NOT_CHOSEN = 'bg-transparent text-[var(--charcoal)] border-[var(--color-rule)] hover:border-[var(--charcoal)]';

export function LofiStudio({ lofi, open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const minutesLeft = Math.ceil(lofi.sleepLeft / 60);

  return (
    <div
      className="sheet-fade fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[var(--color-veil)] p-3 font-sans sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Haus Lo-Fi"
    >
      <div className="my-auto w-full max-w-3xl overflow-hidden rounded-3xl border-2 border-[var(--charcoal)] bg-[var(--cream)] text-[var(--charcoal)]">
        <div className="border-b-2 border-[var(--charcoal)]">
          <ArcadePreview game="lofi" />
        </div>
        <div className="flex items-center justify-between gap-4 border-b-2 border-[var(--charcoal)] bg-[var(--charcoal)] px-4 py-3 text-[var(--cream)] sm:px-6">
          <div className="min-w-0">
            <p className="text-base leading-normal text-[var(--dark-muted)]">{lofi.playing ? 'กำลังเล่น' : 'พร้อมเล่น'}</p>
            <h2 className="truncate text-xl font-bold leading-relaxed">{lofi.track.name}</h2>
          </div>
          <LevelBars lofi={lofi} bars={14} className="h-10 w-28 shrink-0 sm:w-40" />
        </div>

        <div className="flex flex-col gap-6 p-4 sm:p-6">
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <ArcadeButton big onClick={lofi.toggle}>
              {lofi.playing ? 'พักเพลง' : 'เล่นเพลง'}
            </ArcadeButton>
            <ArcadeButton big kind="outline" onClick={onClose}>
              ปิดหน้าต่าง
            </ArcadeButton>
          </div>

          <section className="flex flex-col gap-3">
            <h3 className="text-base font-bold leading-normal">เลือกบรรยากาศ</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {LOFI_TRACKS.map((t) => {
                const active = t.id === lofi.trackId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => lofi.play(t.id)}
                    aria-pressed={active}
                    className={`px-4 py-3 text-left ${CHOICE} ${active ? CHOSEN : NOT_CHOSEN}`}
                  >
                    <span className="block text-base font-bold leading-normal">{t.name}</span>
                    <span className={`block text-base leading-normal ${active ? 'text-[var(--on-plum-2)]' : 'text-[var(--color-muted)]'}`}>
                      {t.mood}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="text-base font-bold leading-normal">ปรับเสียง</h3>
            <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              {MIXER.map((m) => (
                <label key={m.id} className="flex flex-col">
                  <span className="flex justify-between text-base leading-normal">
                    <span>{m.label}</span>
                    <span className="font-mono text-[var(--color-muted)]">{Math.round(lofi.volumes[m.id] * 100)}</span>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={lofi.volumes[m.id]}
                    onChange={(e) => lofi.setVolume(m.id, parseFloat(e.target.value))}
                    className={SLIDER}
                  />
                </label>
              ))}
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-base font-bold leading-normal">ตั้งเวลาปิดเพลง</h3>
              {lofi.sleepLeft > 0 && (
                <span className="text-base leading-normal text-[var(--color-muted)]">
                  อีก <span className="font-mono">{minutesLeft}</span> นาที
                </span>
              )}
            </div>
            <div className="grid grid-cols-4 gap-2">
              {SLEEP_OPTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => lofi.setSleepMinutes(m)}
                  aria-pressed={lofi.sleepMinutes === m}
                  className={`min-h-12 text-base font-bold leading-normal ${CHOICE} ${lofi.sleepMinutes === m ? CHOSEN : NOT_CHOSEN}`}
                >
                  {m === 0 ? 'ไม่ตั้ง' : `${m} นาที`}
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
