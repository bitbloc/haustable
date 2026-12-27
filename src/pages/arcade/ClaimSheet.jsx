/**
 * ClaimSheet.jsx
 * Saving a score: members save and get their reward, guests sign in with LINE or leave a nickname.
 */
import React, { useEffect } from 'react';
import { ArcadeButton } from './game/ui/ArcadeScreens';
import { PixelNumber } from './game/ui/PixelNumber';
import { getArcadeRank } from './game/utils/pixelSoundEngine';
import { getRunRewards } from './game/utils/arcadeRewards';

export function RankBadge({ score }) {
  const rank = getArcadeRank(score);
  return (
    <span
      className={`inline-flex h-8 min-w-10 shrink-0 items-center justify-center rounded-lg border-2 px-2 font-mono text-base font-medium leading-none ${rank.badgeBg} ${rank.badgeText} ${rank.badgeBorder}`}
    >
      {rank.rank}
    </span>
  );
}

const TITLES = {
  idle: 'บันทึกคะแนน',
  saving: 'กำลังบันทึกคะแนน',
  success: 'บันทึกคะแนนแล้ว',
  error: 'ยังบันทึกไม่สำเร็จ'
};

export default function ClaimSheet({
  score,
  isMember,
  stats,
  status,
  error,
  result,
  lineBusy,
  guestName,
  onGuestName,
  guestBusy,
  onGuestSubmit,
  onLine,
  onSave,
  onClose
}) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const { earned } = getRunRewards(score, stats);
  const rank = getArcadeRank(score);

  return (
    <div className="sheet-fade fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-veil)] p-3 sm:p-4 font-sans">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="claim-title"
        className="my-auto flex w-full max-w-[440px] flex-col gap-4 rounded-3xl border-2 border-[var(--charcoal)] bg-[var(--cream)] p-4 text-[var(--charcoal)] sm:p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="claim-title" className="font-display text-2xl leading-normal">
              {TITLES[status]}
            </h2>
            <div className="mt-1 flex items-center gap-2 text-base leading-normal text-[var(--color-muted)]">
              <RankBadge score={score} />
              <span>{rank.titleTh}</span>
            </div>
          </div>
          <PixelNumber value={score} pixel={5} className="mt-2 shrink-0" />
        </div>

        {status === 'success' && (
          <>
            <p className="rounded-2xl bg-[var(--color-paper-2)] p-4 text-base leading-normal" role="status">
              {result}
            </p>
            <ArcadeButton big onClick={onClose} className="w-full" autoFocus>
              ปิด
            </ArcadeButton>
          </>
        )}

        {status === 'saving' && (
          <p className="text-base leading-normal text-[var(--color-muted)]" role="status">
            รอสักครู่
          </p>
        )}

        {status === 'error' && (
          <>
            <p className="text-base leading-normal text-[var(--error-red)]" role="alert">
              {error}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <ArcadeButton onClick={onSave}>ลองใหม่</ArcadeButton>
              <ArcadeButton kind="outline" onClick={onClose}>
                ปิด
              </ArcadeButton>
            </div>
          </>
        )}

        {status === 'idle' && isMember && (
          <div className="flex flex-col gap-2">
            <ArcadeButton big onClick={onSave} className="w-full" autoFocus>
              {earned ? `บันทึกและรับ ${earned}` : 'บันทึกคะแนนขึ้นอันดับ'}
            </ArcadeButton>
            <ArcadeButton kind="outline" onClick={onClose} className="w-full">
              ไว้ทีหลัง
            </ArcadeButton>
          </div>
        )}

        {status === 'idle' && !isMember && (
          <>
            <div className="flex flex-col gap-2">
              <p className="text-base leading-normal">
                {earned
                  ? `คะแนนนี้รับได้ ${earned} เข้าด้วย LINE เพื่อรับ`
                  : 'เข้าด้วย LINE แล้วเหรียญ XH จะสะสมไว้ในบัญชีคุณ'}
              </p>
              <ArcadeButton big kind={earned ? 'primary' : 'secondary'} onClick={onLine} disabled={lineBusy} className="w-full">
                {lineBusy ? 'กำลังเปิด LINE' : 'เข้าด้วย LINE'}
              </ArcadeButton>
            </div>

            <form onSubmit={onGuestSubmit} className="flex flex-col gap-2 border-t border-[var(--color-rule)] pt-4">
              <label htmlFor="claim-name" className="text-base leading-normal">
                หรือขึ้นอันดับด้วยชื่อเล่น ไม่ได้รับเหรียญ
              </label>
              <div className="flex gap-2">
                <input
                  id="claim-name"
                  type="text"
                  value={guestName}
                  onChange={(e) => onGuestName(e.target.value)}
                  placeholder="ชื่อเล่น"
                  maxLength={15}
                  autoComplete="nickname"
                  className="min-h-12 min-w-0 flex-1 rounded-2xl border-2 border-[var(--charcoal)] bg-transparent px-4 font-sans text-base leading-normal placeholder:text-[var(--color-neutral)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-plum)]"
                />
                <ArcadeButton type="submit" kind={earned ? 'outline' : 'primary'} disabled={guestBusy}>
                  {guestBusy ? 'กำลังบันทึก' : 'บันทึก'}
                </ArcadeButton>
              </div>
            </form>

            <ArcadeButton kind="outline" onClick={onClose} className="w-full">
              ไม่บันทึก
            </ArcadeButton>
          </>
        )}
      </div>
    </div>
  );
}
