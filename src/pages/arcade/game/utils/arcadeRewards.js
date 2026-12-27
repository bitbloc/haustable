/**
 * arcadeRewards.js
 * What a score earns, in the words shown to players.
 * Mirrors claim_arcade_rewards() in the database, which is what really pays out.
 */
export const WEEKLY_COIN_CAP = 5;

export const REWARD_STEPS = [
  { target: 20, gives: 'รับ 1 XH', coins: 1, statKey: 'todayPipe20' },
  { target: 35, gives: 'รับเพิ่มอีก 1 XH', coins: 1, statKey: 'todayPipe35' },
  { target: 40, gives: 'รับตั๋วสุ่มรางวัล 1 ใบ', coins: 0, statKey: 'todayRaffle40' }
];

/**
 * What this score can still claim today, and the next step to aim for.
 * `stats` is the member's claim record; leave it out for a guest, who has none.
 */
export function getRunRewards(score, stats = {}) {
  const value = Math.max(0, Math.floor(Number(score) || 0));
  const capReached = (stats?.weeklyTotal || 0) >= WEEKLY_COIN_CAP;
  const open = REWARD_STEPS.filter((step) => !stats?.[step.statKey] && !(step.coins > 0 && capReached));

  const reached = open.filter((step) => value >= step.target);
  const coins = reached.reduce((sum, step) => sum + step.coins, 0);
  const parts = [];
  if (coins > 0) parts.push(`${coins} XH`);
  if (reached.some((step) => step.coins === 0)) parts.push('ตั๋วสุ่มรางวัล 1 ใบ');

  const nextStep = open.find((step) => value < step.target) || null;
  return {
    earned: parts.join(' และ'),
    next: nextStep
      ? { target: nextStep.target, gives: nextStep.gives, left: nextStep.target - value, progress: value / nextStep.target }
      : null
  };
}
