/**
 * stageFit.js
 * Works out how a game's fixed world sits on the current screen.
 *
 * The playable world never changes size (so scores stay comparable between devices).
 * On a tall phone the stage fills the whole screen and the spare height becomes extra
 * scenery above and below; on a wide screen the stage is a framed box.
 */
const even = (v) => Math.round(v / 2) * 2;

// Share of the spare height that goes to the sky; the rest is ground under the thumbs
const SKY_SHARE = 0.6;
const MAX_STRETCH = 1.9;
const FRAME_PAD = 16;

export function fitStage({ availW, availH, worldW, worldH, maxScale = 1.6 }) {
  if (!(availW > 0) || !(availH > 0)) return null;

  const fillScale = availW / worldW;
  const heightAtFill = availH / fillScale;

  if (heightAtFill >= worldH) {
    const stageH = Math.min(even(heightAtFill), even(worldH * MAX_STRETCH));
    return {
      width: availW,
      height: Math.round(Math.min(availH, stageH * fillScale)),
      stageH,
      top: even((stageH - worldH) * SKY_SHARE),
      framed: false
    };
  }

  const scale = Math.min((availH - FRAME_PAD * 2) / worldH, (availW - FRAME_PAD * 2) / worldW, maxScale);
  if (scale <= 0) return null;
  return {
    width: Math.floor(worldW * scale),
    height: Math.floor(worldH * scale),
    stageH: worldH,
    top: 0,
    framed: true
  };
}

/**
 * Splits real elapsed time into whole 60 Hz steps, so a game moves at the same speed on
 * 60, 90 and 120 Hz screens. Returns the number of steps to run and the time left over.
 */
export const STEP_MS = 1000 / 60;
const MAX_STEPS = 4;

export function takeSteps(carryMs, elapsedMs) {
  // A 60 Hz screen reports 16.6-16.8 ms; treat that as exactly one step to avoid judder
  const elapsed = Math.abs(elapsedMs - STEP_MS) < 1.5 ? STEP_MS : Math.max(0, elapsedMs);
  const total = carryMs + elapsed;
  const steps = Math.floor(total / STEP_MS + 1e-6);
  if (steps > MAX_STEPS) return { steps: MAX_STEPS, carry: 0 };
  return { steps, carry: Math.max(0, total - steps * STEP_MS) };
}
