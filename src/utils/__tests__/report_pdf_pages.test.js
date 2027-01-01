import { describe, expect, it } from 'vitest';
import { pageBreaks } from '../reportPdfExport';

const rows = (from, count, size) => Array.from({ length: count }, (_, i) => ({ top: from + i * size, bottom: from + (i + 1) * size }));
const isCut = (span, pages) => pages.some(({ end }) => end > span.top + 0.5 && end < span.bottom - 0.5);

describe('pageBreaks', () => {
    it('keeps a short report on one page', () => {
        expect(pageBreaks({ height: 800, pageHeight: 1000 })).toEqual([{ start: 0, end: 800 }]);
    });

    it('never cuts through a row, and loses none', () => {
        const keep = rows(0, 60, 47);
        const pages = pageBreaks({ height: 60 * 47, pageHeight: 1000, keep });
        expect(keep.some((r) => isCut(r, pages))).toBe(false);
        expect(pages.every((p) => p.end - p.start <= 1000)).toBe(true);
        expect(keep.every((r) => pages.some((p) => r.top >= p.start && r.bottom <= p.end))).toBe(true);
    });

    it('moves a whole panel to the next page when the page is at least half full', () => {
        const panels = [{ top: 0, bottom: 600 }, { top: 616, bottom: 1300 }];
        const pages = pageBreaks({ height: 1300, pageHeight: 1000, keep: rows(616, 10, 60), panels });
        expect(pages).toEqual([{ start: 0, end: 616 }, { start: 616, end: 1300 }]);
    });

    it('splits a panel between rows rather than leave most of a page empty', () => {
        const panels = [{ top: 0, bottom: 200 }, { top: 216, bottom: 1200 }];
        const keep = rows(216, 16, 60);
        const pages = pageBreaks({ height: 1200, pageHeight: 1000, keep, panels });
        expect(pages[0].end).toBe(216 + 13 * 60);
        expect(keep.some((r) => isCut(r, pages))).toBe(false);
    });

    it('starts the next page on content, not on the gap before it', () => {
        const pages = pageBreaks({ height: 1500, pageHeight: 1000, keep: [{ top: 0, bottom: 980 }, { top: 1040, bottom: 1500 }] });
        expect(pages[1].start).toBe(1040);
    });

    it('still ends when one piece is taller than a page', () => {
        const pages = pageBreaks({ height: 2500, pageHeight: 1000, keep: [{ top: 0, bottom: 2500 }] });
        expect(pages.map((p) => p.end)).toEqual([1000, 2000, 2500]);
    });
});
