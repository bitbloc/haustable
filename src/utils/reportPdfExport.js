// A back-office report on screen -> an A4 PDF file (AGENTS.md §10: digital export, no thermal print).
//
// The report is copied off screen at A4 width, cut into pages between rows (never through a row
// or a line of text), and handed to the same A4 generator the tax documents use, which embeds the
// brand fonts and knows how to save on a phone.
//
// Styling: everything inside the copy matches the `pdf:` variant (src/index.css), so the PDF has
// one layout whether it was made on a phone or a desktop. Markup the cutter reads:
//   data-pdf-panel  a box that stays on one page when it fits
//   data-pdf-keep   a piece that is never cut
//   data-export-hide  left out (buttons)

import { generateTaxDocumentPdf, isMobileBrowser } from './taxPdfHelper';

// A4 at 96 dpi, the size generateTaxDocumentPdf captures
const SHEET = { width: 794, height: 1123, side: 40, top: 40, bottom: 56 };
const CONTENT_WIDTH = SHEET.width - SHEET.side * 2;
const CONTENT_HEIGHT = SHEET.height - SHEET.top - SHEET.bottom;

// A heading never ends a page: this much of what follows stays with it
const SECTION_HEAD = 184;
const PANEL_HEAD = 104;
const PANEL_TAIL = 48;

/**
 * Where to cut one long column into pages. Every number is px from the top of the column.
 * keep: spans that are never cut. panels: spans kept whole when that still fills most of the page.
 * A span taller than a page cannot be kept and is ignored.
 */
export function pageBreaks({ height, pageHeight, keep = [], panels = [] }) {
    const fits = (s) => s.bottom - s.top <= pageHeight;
    const rows = keep.filter(fits);
    const whole = [...rows, ...panels.filter(fits)];
    const content = [...keep, ...panels];

    // The lowest y at or above `limit` that runs through none of the spans
    const clear = (spans, limit) => {
        let y = limit;
        for (;;) {
            const cut = spans.filter((s) => s.top < y - 0.5 && s.bottom > y + 0.5);
            if (!cut.length) return y;
            y = Math.min(...cut.map((s) => s.top));
        }
    };

    const pages = [];
    let start = 0;
    while (height - start > pageHeight + 0.5) {
        const limit = start + pageHeight;
        let end = clear(whole, limit);
        if (end - start < pageHeight * 0.5) end = clear(rows, limit);
        if (end - start < 1) end = limit;
        pages.push({ start, end });
        // The next page opens on content, not on the gap before it. Only a real gap is skipped:
        // inside a piece that had to be cut, the next page carries on from the same line.
        const inside = content.some((s) => s.top < end - 0.5 && s.bottom > end + 0.5);
        const next = Math.min(...content.map((s) => s.top).filter((t) => t >= end - 0.5));
        start = inside || !Number.isFinite(next) ? end : Math.max(end, next);
    }
    if (height - start > 0.5 || !pages.length) pages.push({ start, end: height });
    return pages;
}

function measure(root) {
    const origin = root.getBoundingClientRect().top;
    const span = (rect) => ({ top: rect.top - origin, bottom: rect.bottom - origin });
    const boxes = (list) => [...list].map((el) => span(el.getBoundingClientRect())).filter((s) => s.bottom - s.top > 0);

    const keep = boxes(root.querySelectorAll('tr, li, dl > div, [role="row"], figure, [data-pdf-keep]'));
    const panels = boxes(root.querySelectorAll('[data-pdf-panel]'));
    const sections = boxes(root.children);
    sections.forEach((s) => keep.push({ top: s.top, bottom: Math.min(s.bottom, s.top + SECTION_HEAD) }));
    panels.forEach((p) => {
        keep.push({ top: p.top, bottom: Math.min(p.bottom, p.top + PANEL_HEAD) });
        keep.push({ top: Math.max(p.top, p.bottom - PANEL_TAIL), bottom: p.bottom });
    });

    // Every line of running text, so a long write-up can break between lines
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
        if (!walker.currentNode.data.trim()) continue;
        range.selectNodeContents(walker.currentNode);
        for (const rect of range.getClientRects()) {
            // 1px in from each side: neighbouring lines may touch, and must not read as one block
            if (rect.height > 2) keep.push({ top: rect.top - origin + 1, bottom: rect.bottom - origin - 1 });
        }
    }
    return { height: root.scrollHeight, keep, panels, sections };
}

const box = (style, ...children) => {
    const el = document.createElement('div');
    Object.assign(el.style, { boxSizing: 'border-box', ...style });
    el.append(...children);
    return el;
};

/**
 * @param {HTMLElement} element the report on screen; each direct child is a section
 * @param {{ fileName: string, footer: string }} options footer: the line at the foot of every page
 * @returns the result of generateTaxDocumentPdf, ready for saveOrShareTaxPdf / downloadTaxPdf
 */
export async function exportReportPdf(element, { fileName, footer }) {
    if (!element) throw new Error('ไม่พบรายงานที่จะสร้าง PDF');

    const host = box({ position: 'fixed', left: '-10000px', top: '0', width: `${SHEET.width}px`, zIndex: '-1' });
    host.className = 'pdf-sheet font-sans text-[var(--color-ink)]';
    host.setAttribute('aria-hidden', 'true');
    host.style.setProperty('--color-paper', 'white'); // paper, like the shop's other A4 documents

    const source = element.cloneNode(true);
    source.querySelectorAll('[data-export-hide]').forEach((n) => n.remove());
    Object.assign(source.style, { width: `${CONTENT_WIDTH}px`, maxWidth: 'none', margin: '0' });
    host.append(source);
    document.body.append(host);

    try {
        await document.fonts?.ready; // line heights and wraps are measured with the real fonts
        const { height, keep, panels, sections } = measure(source);
        const pages = pageBreaks({ height, pageHeight: CONTENT_HEIGHT, keep, panels });

        const visible = [...source.children].filter((el) => el.getBoundingClientRect().height > 0);
        const sheets = pages.map(({ start, end }, i) => {
            const copy = source.cloneNode(true);
            const copies = [...source.children].map((el, n) => (visible.includes(el) ? copy.children[n] : null)).filter(Boolean);
            // Sections on other pages keep their height but not their content: less to draw per page
            copies.forEach((el, n) => {
                const s = sections[n];
                if (s.bottom > start && s.top < end) return;
                el.replaceChildren();
                Object.assign(el.style, { height: `${s.bottom - s.top}px`, boxSizing: 'border-box' });
            });
            Object.assign(copy.style, { position: 'absolute', left: '0', top: `${-start}px` });

            const sheet = box(
                { position: 'relative', width: `${SHEET.width}px`, height: `${SHEET.height}px`, overflow: 'hidden', background: 'white' },
                box({ position: 'absolute', left: `${SHEET.side}px`, top: `${SHEET.top}px`, width: `${CONTENT_WIDTH}px`, height: `${end - start}px`, overflow: 'hidden' }, copy),
                box({
                    position: 'absolute', left: `${SHEET.side}px`, right: `${SHEET.side}px`, bottom: '20px', display: 'flex', justifyContent: 'space-between',
                    fontSize: '12px', lineHeight: '20px', color: 'var(--color-neutral)',
                }, box({}, footer), box({}, `หน้า ${i + 1} / ${pages.length}`)),
            );
            sheet.className = 'print-page-sheet';
            return sheet;
        });
        host.replaceChildren(...sheets);
        return await generateTaxDocumentPdf(host, {
            fileName,
            pixelRatio: isMobileBrowser() ? 2 : 3, // 288 dpi prints sharp; 192 on a phone to spare its memory
            imageFormat: 'jpeg', // jsPDF unpacks and repacks a PNG, over a second a page; the text looks the same
            capture: {
                quality: 0.92,
                // html-to-image multiplies a given canvas size by pixelRatio again: left out, 3 means 3
                canvasWidth: undefined,
                canvasHeight: undefined,
                // It copies every computed property of every node, and 4 in 10 are custom properties that
                // the others have already resolved. (It keeps the first list it gets until the page reloads.)
                includeStyleProperties: [...getComputedStyle(host)].filter((name) => !name.startsWith('--')),
            },
        });
    } finally {
        host.remove();
    }
}
