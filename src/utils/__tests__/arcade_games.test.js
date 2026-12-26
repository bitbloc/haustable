import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fitStage, takeSteps } from '../../pages/arcade/game/utils/stageFit';
import { getRunRewards, REWARD_STEPS, WEEKLY_COIN_CAP } from '../../pages/arcade/game/utils/arcadeRewards';
import { getArcadeRank, getBangkokMonthInfo, syncMonthlyArcadeStorage } from '../../pages/arcade/game/utils/pixelSoundEngine';

const stepsInTenSeconds = (hz) => {
  let carry = 0;
  let steps = 0;
  for (let frame = 0; frame < hz * 10; frame += 1) {
    const result = takeSteps(carry, 1000 / hz);
    carry = result.carry;
    steps += result.steps;
  }
  return steps;
};

describe('game clock', () => {
  it.each([60, 90, 120, 144])('runs at the same speed on a %i Hz screen', (hz) => {
    expect(Math.abs(stepsInTenSeconds(hz) - 600)).toBeLessThanOrEqual(1);
  });

  it('gives exactly one step per frame when a 60 Hz screen jitters', () => {
    let carry = 0;
    [16.6, 16.7, 16.8, 16.0, 17.4].forEach((ms) => {
      const result = takeSteps(carry, ms);
      expect(result.steps).toBe(1);
      carry = result.carry;
    });
  });

  it('does not race ahead after the tab was asleep', () => {
    expect(takeSteps(0, 60000)).toEqual({ steps: 4, carry: 0 });
  });

  it('never steps backwards', () => {
    expect(takeSteps(0, -50).steps).toBe(0);
  });
});

describe('fitStage', () => {
  const world = { worldW: 600, worldH: 700 };

  it('fills a tall phone and keeps the whole world inside', () => {
    const fit = fitStage({ availW: 375, availH: 812, ...world });
    expect(fit.framed).toBe(false);
    expect(fit.width).toBe(375);
    expect(fit.height).toBeLessThanOrEqual(812);
    expect(fit.top).toBeGreaterThanOrEqual(0);
    expect(fit.top + world.worldH).toBeLessThanOrEqual(fit.stageH);
  });

  it('frames the world on a wide screen without overflowing', () => {
    const fit = fitStage({ availW: 1440, availH: 900, ...world });
    expect(fit.framed).toBe(true);
    expect(fit.stageH).toBe(world.worldH);
    expect(fit.height).toBeLessThanOrEqual(900);
    expect(fit.width / fit.height).toBeCloseTo(600 / 700, 1);
  });

  it('waits until the screen size is known', () => {
    expect(fitStage({ availW: 0, availH: 812, ...world })).toBeNull();
  });
});

describe('getRunRewards', () => {
  it('has nothing to claim below the first step and says how far it is', () => {
    const { earned, next } = getRunRewards(12);
    expect(earned).toBe('');
    expect(next).toMatchObject({ target: 20, left: 8 });
  });

  it('adds up the steps a guest reached', () => {
    expect(getRunRewards(20).earned).toBe('1 XH');
    expect(getRunRewards(35).earned).toBe('2 XH');
    expect(getRunRewards(40)).toEqual({ earned: '2 XH และตั๋วสุ่มรางวัล 1 ใบ', next: null });
  });

  it('leaves out what a member already claimed today', () => {
    expect(getRunRewards(36, { weeklyTotal: 1, todayPipe20: true }).earned).toBe('1 XH');
    expect(getRunRewards(50, { weeklyTotal: 2, todayPipe20: true, todayPipe35: true, todayRaffle40: true })).toEqual({
      earned: '',
      next: null
    });
  });

  it('promises only the raffle ticket once the weekly cap is reached', () => {
    const { earned, next } = getRunRewards(36, { weeklyTotal: WEEKLY_COIN_CAP });
    expect(earned).toBe('');
    expect(next.target).toBe(40);
  });

  it('matches the steps the database pays out', () => {
    expect(REWARD_STEPS.map((s) => [s.target, s.coins])).toEqual([[20, 1], [35, 1], [40, 0]]);
  });
});

describe('getArcadeRank', () => {
  it('gives every rank a filled-in badge', () => {
    [0, 10, 20, 35, 45, 200].forEach((score) => {
      const rank = getArcadeRank(score);
      [rank.rank, rank.titleTh, rank.badgeBg, rank.badgeText, rank.badgeBorder].forEach((value) => {
        expect(value).toBeTruthy();
      });
    });
  });
});

describe('monthly reset', () => {
  let store;
  beforeEach(() => {
    store = new Map();
    const localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    };
    vi.stubGlobal('window', { localStorage });
    vi.stubGlobal('localStorage', localStorage);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('clears both personal bests when a new month starts', () => {
    store.set('arcade_leaderboard_month', '2000-01');
    store.set('tai_pla_high_score', '31');
    store.set('flappy_high_score', '25');
    syncMonthlyArcadeStorage();
    expect(store.get('tai_pla_high_score')).toBe('0');
    expect(store.get('flappy_high_score')).toBe('0');
    expect(store.get('arcade_leaderboard_month')).toBe(getBangkokMonthInfo().monthKey);
  });

  it('keeps them within the same month', () => {
    store.set('arcade_leaderboard_month', getBangkokMonthInfo().monthKey);
    store.set('flappy_high_score', '25');
    syncMonthlyArcadeStorage();
    expect(store.get('flappy_high_score')).toBe('25');
  });
});
