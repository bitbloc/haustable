import React, { useState } from 'react';

// Longer than any real shift here: a shift open this long was most likely never closed
const LEFT_OPEN_HOURS = 12;

const PRIMARY = 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)]';
const SECONDARY = 'bg-[var(--color-paper)] text-[var(--color-ink)] border-[var(--color-ink)]';
const BUTTON = 'w-full min-h-[56px] px-4 py-3 border rounded-md text-base leading-normal font-bold cursor-pointer touch-manipulation';

/**
 * Shown after a correct PIN when the open shift belongs to somebody else. Entering it puts this
 * person's name on that shift, so it only happens when they choose it.
 */
export default function POSShiftTakeoverPrompt({ shift, staffName, onCloseShift, onTakeOver, onBack }) {
    const openedAt = new Date(shift.openedAt);
    const [wasLeftOpen] = useState(() => Date.now() - openedAt.getTime() >= LEFT_OPEN_HOURS * 60 * 60 * 1000);
    const openedText = `${openedAt.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })} ${openedAt.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.`;

    return (
        <div className="fixed inset-0 bg-[var(--color-paper)] z-50 flex items-center justify-center p-4 overflow-y-auto">
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="shift-takeover-title"
                className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-md p-8 max-w-md w-full flex flex-col gap-6 font-sans text-[var(--color-ink)]"
            >
                <div className="flex flex-col gap-2">
                    <h2 id="shift-takeover-title" className="text-xl leading-normal font-bold">กะของ {shift.staffName} ยังไม่ปิด</h2>
                    <p className="text-base leading-relaxed">เปิดไว้ตั้งแต่ {openedText}</p>
                    <p className="text-base leading-relaxed text-[var(--color-muted)]">
                        {wasLeftOpen
                            ? 'น่าจะลืมปิด ให้ปิดกะนี้ก่อน ยอดขายจะได้ไม่ปนกัน'
                            : 'จะขายต่อในกะนี้ หรือปิดกะนี้แล้วเปิดกะใหม่'}
                    </p>
                </div>

                <div className="flex flex-col gap-3">
                    <button type="button" onClick={onCloseShift} className={`${BUTTON} ${wasLeftOpen ? PRIMARY : SECONDARY}`}>
                        ปิดกะของ {shift.staffName}
                    </button>
                    <button type="button" onClick={onTakeOver} className={`${BUTTON} ${wasLeftOpen ? SECONDARY : PRIMARY}`}>
                        ขายต่อในกะนี้ เปลี่ยนชื่อเป็น {staffName}
                    </button>
                    <button
                        type="button"
                        onClick={onBack}
                        className="w-full min-h-[48px] text-base leading-normal text-[var(--color-muted)] underline underline-offset-4 cursor-pointer touch-manipulation"
                    >
                        กลับไปใส่ PIN
                    </button>
                </div>
            </div>
        </div>
    );
}
