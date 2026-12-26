/**
 * taiPlaMusic.js
 * Background music for Tai-Pla Run, synthesised with Web Audio on a 16-step grid.
 */
import { pixelSound } from './pixelSoundEngine';

export const BGM_TRACKS = [
  { id: 'swing_jazz', title: 'สวิงแจ๊ส', bpm: 122 },
  { id: 'indie_rock', title: 'ร็อกอินดี้', bpm: 132 },
  { id: 'mekong_funk', title: 'ฟังก์หมอลำ', bpm: 112 },
  { id: 'sunset_lofi', title: 'โลไฟเย็น', bpm: 86 }
];

class TaiPlaMusic {
  constructor() {
    this.timer = null;
    this.gain = null;
    this.ctx = null;
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.gain) {
      try {
        this.gain.gain.linearRampToValueAtTime(0.0001, this.ctx.currentTime + 0.12);
      } catch {
        // The context may already be closed
      }
      this.gain = null;
    }
  }

  /** `fast` is the fever tempo. */
  start(trackId, fast = false) {
    this.stop();
    try {
      const ctx = pixelSound.getContext();
      if (!ctx) return;

      const track = BGM_TRACKS.find(t => t.id === trackId) || BGM_TRACKS[0];
      const effectiveBpm = fast ? track.bpm * 1.2 : track.bpm;
      const stepTimeMs = (60000 / effectiveBpm) / 4; // 16th note in ms
      let step = 0;

      // Master BGM gain with warm low-pass filter so BGM sits smoothly under SFX
      const bgmFilter = ctx.createBiquadFilter();
      bgmFilter.type = 'lowpass';
      bgmFilter.frequency.setValueAtTime(3200, ctx.currentTime);

      const bgmGain = ctx.createGain();
      bgmGain.gain.setValueAtTime(0.18, ctx.currentTime);
      bgmFilter.connect(bgmGain);
      bgmGain.connect(ctx.destination);
      this.gain = bgmGain;
      this.ctx = ctx;

      // Pre-generate crisp percussion noise buffer for hi-hats & snares
      const noiseLen = Math.floor(ctx.sampleRate * 0.12);
      const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const noiseData = noiseBuf.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        noiseData[i] = Math.random() * 2 - 1;
      }

      const playDrumNoise = (now, freq, dur, vol, type = 'highpass') => {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        const flt = ctx.createBiquadFilter();
        flt.type = type;
        flt.frequency.setValueAtTime(freq, now);
        const g = ctx.createGain();
        g.gain.setValueAtTime(vol, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        src.connect(flt);
        flt.connect(g);
        g.connect(bgmFilter);
        src.start(now);
        src.stop(now + dur + 0.01);
      };

      const playKick = (now, startFreq = 135, vol = 0.16) => {
        const kick = ctx.createOscillator();
        const kg = ctx.createGain();
        kick.type = 'sine';
        kick.frequency.setValueAtTime(startFreq, now);
        kick.frequency.exponentialRampToValueAtTime(36, now + 0.09);
        kg.gain.setValueAtTime(vol, now);
        kg.gain.exponentialRampToValueAtTime(0.0001, now + 0.10);
        kick.connect(kg);
        kg.connect(bgmFilter);
        kick.start(now);
        kick.stop(now + 0.11);
      };

      // Warm overdrive distortion curve for Indie Rock
      let distortionCurve = null;
      if (track.id === 'indie_rock') {
        const n = 256;
        const curve = new Float32Array(n);
        const deg = Math.PI / 180;
        const k = 32;
        for (let i = 0; i < n; i++) {
          const x = (i * 2) / n - 1;
          curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
        }
        distortionCurve = curve;
      }

      const scheduleStep = () => {
        if (!pixelSound.isSoundEnabled()) return;
        const now = ctx.currentTime;
        const s = step % 16;
        const bar = Math.floor(step / 16) % 8;

        // 1. Crisp Chiptune Drum & Rhythm Percussion
        if (track.id === 'swing_jazz') {
          // Swung Jazz Ride / Hi-Hat on 0, 4, 7, 8, 12, 15
          if (s === 0 || s === 4 || s === 7 || s === 8 || s === 12 || s === 15) {
            playDrumNoise(now, s === 7 || s === 15 ? 6800 : 8200, 0.045, s === 7 || s === 15 ? 0.035 : 0.06, 'highpass');
          }
          if (s === 0 || s === 8) playKick(now, 115, 0.13);
          if (s === 4 || s === 12) playDrumNoise(now, 1800, 0.07, 0.05, 'bandpass');
        } else if (track.id === 'indie_rock') {
          if (s === 0 || s === 8 || s === 10) playKick(now, 145, 0.18);
          if (s === 4 || s === 12) {
            playDrumNoise(now, 1400, 0.10, 0.11, 'bandpass');
            playKick(now, 190, 0.09);
          }
          if (s % 2 === 0) playDrumNoise(now, 7500, 0.035, 0.04, 'highpass');
        } else if (track.id === 'mekong_funk') {
          if (s === 0 || s === 6 || s === 10) playKick(now, 135, 0.17);
          if (s === 4 || s === 12) playDrumNoise(now, 1650, 0.085, 0.10, 'bandpass');
          if (s % 2 === 0) playDrumNoise(now, 8000, 0.03, s % 4 === 2 ? 0.055 : 0.03, 'highpass');
        } else if (track.id === 'sunset_lofi') {
          if (s === 0 || s === 10) playKick(now, 110, 0.14);
          if (s === 4 || s === 12) playDrumNoise(now, 1200, 0.08, 0.06, 'bandpass');
          if (s % 4 === 2) playDrumNoise(now, 6000, 0.04, 0.03, 'highpass');
        }

        // 2. Bass, Chords & Catchy Chiptune Lead Melodies
        if (track.id === 'swing_jazz') {
          // Walking Upright Bass on quarter beats (0, 4, 8, 12)
          if (s % 4 === 0) {
            const jazzWalking = [
              [73.42, 98.00, 110.00, 123.47],
              [98.00, 123.47, 130.81, 146.83],
              [130.81, 164.81, 146.83, 123.47],
              [110.00, 138.59, 146.83, 164.81],
              [92.50, 110.00, 130.81, 146.83],
              [123.47, 155.56, 174.61, 196.00],
              [82.41, 123.47, 146.83, 164.81],
              [69.30, 103.83, 123.47, 138.59]
            ];
            const quarter = Math.floor(s / 4);
            const freq = jazzWalking[bar][quarter];
            const bass = ctx.createOscillator();
            const bg = ctx.createGain();
            bass.type = 'triangle';
            bass.frequency.setValueAtTime(freq, now);
            bg.gain.setValueAtTime(0.15, now);
            bg.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
            bass.connect(bg);
            bg.connect(bgmFilter);
            bass.start(now);
            bass.stop(now + 0.25);
          }

          // Comping piano chords on syncopated off-beats (2, 7, 11)
          if (s === 2 || s === 7 || s === 11) {
            const jazzChords = [
              [293.66, 349.23, 440.00, 523.25],
              [246.94, 329.63, 349.23, 440.00],
              [261.63, 329.63, 392.00, 493.88],
              [220.00, 277.18, 349.23, 415.30],
              [349.23, 440.00, 523.25, 659.25],
              [311.13, 392.00, 493.88, 622.25],
              [329.63, 392.00, 493.88, 587.33],
              [277.18, 349.23, 415.30, 493.88]
            ];
            jazzChords[bar].forEach((f, idx) => {
              const pOsc = ctx.createOscillator();
              const pGain = ctx.createGain();
              pOsc.type = 'triangle';
              pOsc.frequency.setValueAtTime(f, now + idx * 0.01);
              pGain.gain.setValueAtTime(0.055, now + idx * 0.01);
              pGain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.01 + 0.24);
              pOsc.connect(pGain);
              pGain.connect(bgmFilter);
              pOsc.start(now + idx * 0.01);
              pOsc.stop(now + idx * 0.01 + 0.25);
            });
          }

          // Playful Jazz Vibraphone / Chiptune Lead Hook
          if (s === 0 || s === 3 || s === 6 || s === 10 || s === 14) {
            const jazzLead = [
              [587.33, 659.25, 783.99, 880.00, 659.25],
              [587.33, 493.88, 587.33, 659.25, 783.99],
              [523.25, 587.33, 659.25, 783.99, 987.77],
              [880.00, 783.99, 698.46, 659.25, 554.37],
              [659.25, 783.99, 880.00, 1046.50, 880.00],
              [783.99, 698.46, 622.25, 587.33, 493.88],
              [659.25, 587.33, 493.88, 587.33, 659.25],
              [554.37, 659.25, 783.99, 659.25, 587.33]
            ];
            const noteIdx = [0, 3, 6, 10, 14].indexOf(s);
            const lFreq = jazzLead[bar][noteIdx];
            if (lFreq) {
              const lOsc = ctx.createOscillator();
              const lGain = ctx.createGain();
              lOsc.type = 'sine';
              lOsc.frequency.setValueAtTime(lFreq, now);
              lGain.gain.setValueAtTime(0.075, now);
              lGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
              lOsc.connect(lGain);
              lGain.connect(bgmFilter);
              lOsc.start(now);
              lOsc.stop(now + 0.23);
            }
          }
        } else if (track.id === 'indie_rock') {
          if (s % 2 === 0) {
            const rockRoots = [110.00, 87.31, 130.81, 98.00, 73.42, 82.41, 92.50, 82.41];
            const bass = ctx.createOscillator();
            const bg = ctx.createGain();
            bass.type = 'sawtooth';
            bass.frequency.setValueAtTime(rockRoots[bar], now);
            bg.gain.setValueAtTime(0.10, now);
            bg.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
            bass.connect(bg);
            bg.connect(bgmFilter);
            bass.start(now);
            bass.stop(now + 0.14);
          }

          if (s === 0 || s === 3 || s === 6 || s === 8 || s === 11 || s === 14) {
            const guitarMelody = [
              [440.00, 523.25, 659.25, 523.25, 440.00, 392.00],
              [349.23, 440.00, 523.25, 440.00, 349.23, 329.63],
              [523.25, 659.25, 783.99, 659.25, 523.25, 440.00],
              [392.00, 493.88, 587.33, 493.88, 392.00, 349.23],
              [587.33, 659.25, 783.99, 880.00, 783.99, 659.25],
              [659.25, 783.99, 880.00, 987.77, 880.00, 783.99],
              [739.99, 880.00, 987.77, 1108.73, 987.77, 880.00],
              [659.25, 783.99, 880.00, 783.99, 659.25, 587.33]
            ];
            const noteIdx = [0, 3, 6, 8, 11, 14].indexOf(s);
            const freq = guitarMelody[bar][noteIdx];
            const gOsc = ctx.createOscillator();
            const gGain = ctx.createGain();
            gOsc.type = 'square';
            gOsc.frequency.setValueAtTime(freq, now);

            if (distortionCurve) {
              const shaper = ctx.createWaveShaper();
              shaper.curve = distortionCurve;
              gOsc.connect(shaper);
              shaper.connect(gGain);
            } else {
              gOsc.connect(gGain);
            }

            gGain.gain.setValueAtTime(0.065, now);
            gGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
            gGain.connect(bgmFilter);
            gOsc.start(now);
            gOsc.stop(now + 0.20);
          }
        } else if (track.id === 'mekong_funk') {
          // Funky Slap Bassline
          if (s === 0 || s === 3 || s === 8 || s === 10 || s === 14) {
            const funkBass = [82.41, 110.00, 98.00, 123.47, 110.00, 146.83, 98.00, 123.47];
            const bOsc = ctx.createOscillator();
            const bGain = ctx.createGain();
            bOsc.type = 'triangle';
            bOsc.frequency.setValueAtTime(funkBass[bar] * (s === 3 || s === 14 ? 2 : 1), now);
            bGain.gain.setValueAtTime(0.14, now);
            bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
            bOsc.connect(bGain);
            bGain.connect(bgmFilter);
            bOsc.start(now);
            bOsc.stop(now + 0.15);
          }
          // Isan Phin / Surf Pentatonic Lead Riffs
          if (s === 0 || s === 2 || s === 6 || s === 9 || s === 12 || s === 14) {
            const funkScale = bar < 4
              ? [329.63, 392.00, 440.00, 523.25, 587.33, 659.25]
              : [440.00, 493.88, 587.33, 659.25, 783.99, 880.00];
            const fNote = funkScale[(s + bar * 2) % funkScale.length];
            const fOsc = ctx.createOscillator();
            const fg = ctx.createGain();
            fOsc.type = 'square';
            fOsc.frequency.setValueAtTime(fNote, now);
            fg.gain.setValueAtTime(0.06, now);
            fg.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
            fOsc.connect(fg);
            fg.connect(bgmFilter);
            fOsc.start(now);
            fOsc.stop(now + 0.16);
          }
        } else if (track.id === 'sunset_lofi') {
          // Warm Rhodes Lo-Fi Chords + Gentle Bell Top Melody
          if (s === 0 || s === 8) {
            const lofiChords = [
              [174.61, 261.63, 329.63, 392.00, 440.00],
              [164.81, 246.94, 293.66, 349.23, 392.00],
              [146.83, 293.66, 349.23, 440.00, 523.25],
              [130.81, 261.63, 329.63, 392.00, 493.88],
              [116.54, 233.08, 293.66, 349.23, 440.00],
              [110.00, 220.00, 261.63, 329.63, 392.00],
              [98.00, 196.00, 293.66, 349.23, 440.00],
              [130.81, 261.63, 349.23, 392.00, 523.25]
            ];
            const notes = lofiChords[bar];
            notes.forEach((f, idx) => {
              const lOsc = ctx.createOscillator();
              const lg = ctx.createGain();
              lOsc.type = idx === 0 ? 'triangle' : 'sine';
              lOsc.frequency.setValueAtTime(f, now + idx * 0.025);
              lg.gain.setValueAtTime(idx === 0 ? 0.11 : 0.065, now + idx * 0.025);
              lg.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.025 + 0.65);
              lOsc.connect(lg);
              lg.connect(bgmFilter);
              lOsc.start(now + idx * 0.025);
              lOsc.stop(now + idx * 0.025 + 0.70);
            });
          }
          if (s === 4 || s === 11 || s === 14) {
            const bellNotes = [523.25, 659.25, 783.99, 880.00, 1046.50, 783.99, 659.25, 587.33];
            const bf = bellNotes[(bar + s) % bellNotes.length];
            const bOsc = ctx.createOscillator();
            const bg = ctx.createGain();
            bOsc.type = 'sine';
            bOsc.frequency.setValueAtTime(bf, now);
            bg.gain.setValueAtTime(0.055, now);
            bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
            bOsc.connect(bg);
            bg.connect(bgmFilter);
            bOsc.start(now);
            bOsc.stop(now + 0.38);
          }
        }

        step++;
      };

      this.timer = setInterval(scheduleStep, stepTimeMs);
    } catch (e) {
      console.error('Failed to start in-game music:', e);
    }
  }
}

export const taiPlaMusic = new TaiPlaMusic();
