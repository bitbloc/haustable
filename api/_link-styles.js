// Styles for /link and /cafe (api/link.js). Values follow .agents/AGENTS.md §11 "/link destination page" (owner brief 2026-12-25).
// The leading underscore keeps Vercel from treating this file as a function.
export const LINK_CSS = `
        /* ─── TOKENS ─── */
        :root {
            --ivory: oklch(96.18% 0.0127 86.83);       /* #F6F2E9 page */
            --ivory-2: oklch(92.64% 0.0173 84.59);     /* #ECE6DA one step down: tiles, the set chooser */
            --warm: oklch(86.58% 0.0151 80.70);        /* #D8D2C8 list dividers, photo placeholders */
            --charcoal: oklch(24.50% 0.0048 67.60);    /* #22201E text, 14.53:1 on ivory */
            --muted: oklch(45.30% 0.0136 71.72);       /* #5B554E secondary text, 6.59:1 on ivory, 5.92:1 on ivory-2 */
            --plum: oklch(25.14% 0.0959 349.05);       /* #400529 primary action and emphasis */
            --plum-2: oklch(34.13% 0.0970 346.82);     /* #5A1F42 hover / pressed on plum */
            --on-plum: oklch(84.46% 0.0238 350.20);    /* #D9C6CE secondary text on plum, 10.16:1 */
            --olive: oklch(46.74% 0.0479 132.22);      /* #506044 open now, not spicy, 6.07:1 on ivory */
            --scrim: oklch(16% 0.006 67 / 0.92);

            --font-display: "SOV_monomon", "IBM Plex Sans Thai", -apple-system, "Segoe UI", "Noto Sans Thai", sans-serif;
            --font-body: "IBM Plex Sans Thai", -apple-system, "Segoe UI", "Noto Sans Thai", sans-serif;
            --font-mono: "DM Mono", "IBM Plex Sans Thai", ui-monospace, Menlo, Consolas, monospace;

            --gutter: 20px;
            --section: 72px;
            --h2: 28px;
            --head-h: 64px;
            --bar-h: 64px;
            --stick: 0px;                              /* height of whatever is stuck to the top of the screen */
            --radius: 2px;
            --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
            --z-sticky: 30; --z-bar: 50; --z-modal: 100;
        }
        @media (max-width: 379px) { :root { --gutter: 16px; } }
        @media (min-width: 600px) { :root { --gutter: 32px; --section: 96px; --h2: 34px; } }
        @media (min-width: 900px) { :root { --gutter: 40px; --section: 120px; --h2: 42px; --head-h: 76px; --stick: 76px; --bar-h: 0px; } }

        /* ─── BASE ─── */
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; background: var(--ivory); scroll-behavior: smooth; scroll-padding-top: var(--stick); }
        html, body { overflow-x: clip; }
        body { font-family: var(--font-body); font-size: 16px; line-height: 1.6; color: var(--charcoal); background: var(--ivory); -webkit-font-smoothing: antialiased; }
        a { color: inherit; text-decoration: none; }
        button { font: inherit; color: inherit; cursor: pointer; border: none; background: none; text-align: inherit; }
        img { display: block; max-width: 100%; height: auto; }
        picture { display: contents; }
        ul { list-style: none; }
        a, button, summary { touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
        :focus-visible { outline: 2px solid var(--plum); outline-offset: 3px; }
        /* On plum and on photos a plum ring would vanish */
        :is(.hero-text, .loc-hero, .said, footer, .btn.primary, .full-menu-btn, .sticky-map, .modal) :focus-visible, :is(.sticky-map, .sig-photo, .full-menu-btn):focus-visible { outline-color: var(--ivory); outline-offset: -4px; }
        .num { font-family: var(--font-mono); font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
        .arrow { font-family: var(--font-mono); font-weight: 400; }
        .nb { white-space: nowrap; }
        .vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
        .icon { width: 22px; height: 22px; flex-shrink: 0; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }

        /* Languages: all four are in the page, only the one on <html lang> shows */
        html[lang="th"] :is(.l-en, .l-zh, .l-lo):not(.l-th),
        html[lang="en"] :is(.l-th, .l-zh, .l-lo):not(.l-en),
        html[lang="zh-Hans"] :is(.l-th, .l-en, .l-lo):not(.l-zh),
        html[lang="lo"] :is(.l-th, .l-en, .l-zh):not(.l-lo) { display: none !important; }
        /* Lao has no glyphs in IBM Plex Sans Thai; Noto Sans Lao loads only when Lao is chosen */
        html[lang="lo"] { --font-display: "IBM Plex Sans Thai", "Noto Sans Lao", -apple-system, "Segoe UI", sans-serif; --font-body: "IBM Plex Sans Thai", "Noto Sans Lao", -apple-system, "Segoe UI", sans-serif; }
        html[lang="zh-Hans"] { --font-display: "IBM Plex Sans Thai", -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", sans-serif; --font-body: "IBM Plex Sans Thai", -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", sans-serif; }

        /* ─── LAYOUT ─── */
        .wrap { width: 100%; max-width: calc(1120px + 2 * var(--gutter)); margin-inline: auto; padding-inline: max(var(--gutter), env(safe-area-inset-left)) max(var(--gutter), env(safe-area-inset-right)); }
        .sec { padding-top: var(--section); }
        .tone + .sec { margin-top: 0; }
        .tone { background: var(--ivory-2); margin-top: var(--section); padding-block: var(--section); }
        .tone + .sec { padding-top: var(--section); }
        .title { font-family: var(--font-display); font-size: var(--h2); font-weight: 700; line-height: 1.35; text-wrap: balance; }
        .lede { margin-top: 8px; max-width: 34em; font-size: 17px; }
        .head { margin-bottom: 24px; }
        .head-row { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px 24px; }
        .meta { font-size: 14px; color: var(--muted); white-space: nowrap; }
        .link { display: inline-flex; align-items: center; gap: 8px; min-height: 48px; font-size: 17px; font-weight: 600; text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 6px; transition: text-decoration-color 160ms ease; }
        .btn { min-height: 52px; padding: 8px 20px; display: inline-flex; align-items: center; justify-content: center; gap: 10px; text-align: center; font-size: 17px; font-weight: 600; line-height: 1.4; border-radius: var(--radius); transition: background-color 160ms ease, color 160ms ease, transform 160ms var(--ease-out); }
        .btn.primary { background: var(--plum); color: var(--ivory); }
        .btn.second { border: 1px solid var(--charcoal); }
        .btn:active { transform: scale(0.97); }
        /* Photos are plain rectangles on a warm placeholder: no frames, no rounding, no shadows */
        .shot { display: block; width: 100%; overflow: hidden; background: var(--warm); cursor: zoom-in; }
        .shot img { width: 100%; height: 100%; object-fit: cover; transition: transform 500ms var(--ease-out), opacity 300ms ease; }
        @media (hover: hover) and (pointer: fine) {
            .btn.primary:hover { background: var(--plum-2); }
            .btn.second:hover { background: var(--charcoal); color: var(--ivory); }
            .link:hover { text-decoration-color: transparent; }
            .shot:hover img { transform: scale(1.03); }
        }

        /* ─── HEADER ─── */
        .top { position: relative; z-index: var(--z-sticky); background: var(--ivory); }
        .top-in { height: var(--head-h); display: flex; align-items: center; gap: 12px; }
        .brand { display: flex; align-items: center; gap: 10px; min-width: 0; margin-right: auto; }
        .logo-box { width: 40px; height: 40px; flex-shrink: 0; object-fit: contain; background: var(--plum); }
        .shop-name { display: flex; flex-direction: column; min-width: 0; font-weight: 400; }
        .shop-title { font-family: var(--font-display); font-size: 20px; font-weight: 700; line-height: 1.25; white-space: nowrap; }
        .shop-sub { font-size: 13px; line-height: 1.5; color: var(--muted); white-space: nowrap; }
        .top-nav, .top-map { display: none; }
        .status-cell { display: flex; flex-direction: column; align-items: flex-end; text-align: right; line-height: 1.45; }
        .status-now { display: flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 600; white-space: nowrap; }
        .status-sub { font-size: 13px; color: var(--muted); white-space: nowrap; }
        .status-sub[hidden] { display: none; }
        .dot { width: 8px; height: 8px; flex-shrink: 0; border-radius: 50%; background: var(--olive); }
        .dot.closed { background: var(--muted); }
        .lang { position: relative; flex-shrink: 0; }
        .lang-btn { min-width: 44px; height: 48px; margin-right: -8px; padding: 0 8px; display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; line-height: 1.3; }
        .lang-btn .icon { width: 20px; height: 20px; }
        @media (min-width: 900px) {
            .top { position: sticky; top: 0; border-bottom: 1px solid var(--warm); }
            .top-in { gap: 28px; }
            .logo-box { width: 44px; height: 44px; }
            .shop-title { font-size: 20px; }
            .top-nav { display: flex; gap: 4px; margin-right: 4px; }
            .top-nav .wide-only { display: none; }
            .top-nav a { min-height: 48px; padding: 0 12px; display: flex; align-items: center; font-weight: 600; white-space: nowrap; text-decoration: underline transparent; text-underline-offset: 6px; transition: text-decoration-color 160ms ease; }
            .top-map { display: inline-flex; min-height: 48px; }
            .lang-btn { flex-direction: row; gap: 6px; margin-right: 0; font-size: 15px; }
        }
        @media (min-width: 1160px) { .top-nav .wide-only { display: flex; } }
        @media (hover: hover) and (pointer: fine) { .top-nav a:hover { text-decoration-color: currentColor; } }

        /* Small menus (language, contact): open from the button that opened them */
        .pop { position: absolute; right: 0; z-index: var(--z-bar); min-width: 176px; padding: 6px; background: var(--ivory); border-radius: var(--radius); box-shadow: 0 10px 32px oklch(24.5% 0.005 67 / 0.22); opacity: 0; visibility: hidden; transform: scale(0.97); transition: opacity 120ms var(--ease-out), transform 120ms var(--ease-out), visibility 0s 120ms; }
        .pop[data-open] { opacity: 1; visibility: visible; transform: none; transition: opacity 180ms var(--ease-out), transform 180ms var(--ease-out); }
        .pop.down { top: calc(100% + 4px); transform-origin: top right; }
        .pop.up { bottom: calc(100% + 8px); right: 8px; transform-origin: bottom right; }
        .pop > * { width: 100%; min-height: 48px; padding: 8px 14px; display: flex; align-items: center; justify-content: space-between; gap: 20px; font-size: 16px; font-weight: 600; color: var(--charcoal); white-space: nowrap; transition: background-color 120ms ease; }
        .pop > [aria-pressed="true"] { background: var(--plum); color: var(--ivory); }
        .pop .num { font-weight: 400; color: var(--muted); }
        @media (hover: hover) and (pointer: fine) { .pop > :not([aria-pressed="true"]):hover { background: var(--ivory-2); } }

        /* ─── HERO: the food first ─── */
        .hero { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-areas: "photo" "acts"; }
        .hero-photo { display: block; grid-area: photo; height: clamp(290px, 57svh, 600px); background: var(--warm); }
        .hero-photo img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 0; }
        /* The only gradient on the page: a neutral dark scrim under the words, gone above them, so the food keeps its colour */
        .hero-text { grid-area: photo; align-self: end; position: relative; padding: 88px var(--gutter) 18px; color: var(--ivory); background: linear-gradient(to top, oklch(17% 0.006 67 / 0.9), oklch(17% 0.006 67 / 0.74) 55%, oklch(17% 0.006 67 / 0)); }
        .hero-line { font-family: var(--font-display); font-size: 40px; font-weight: 700; line-height: 1.3; }
        /* Tighter than the Thai rule: two short fixed lines with no lower vowel in the first, read as one sentence (owner 2026-12-25) */
        .hero-line .l-th { line-height: 1.12; }
        .hero-line :is(.l-zh, .l-lo):not(.l-th) { font-size: 34px; line-height: 1.35; }
        .hero-line .l-en:not(.l-th) { font-size: 34px; line-height: 1.15; }
        .story-say, .story-reply { display: block; }
        .story-w { display: inline-block; }
        .hero-sub { margin-top: 8px; font-size: 17px; line-height: 1.5; }
        .hero-acts { grid-area: acts; padding: 14px var(--gutter) 0; }
        .hero-btns { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 8px; }
        .hero-btns .btn { padding-inline: 10px; white-space: nowrap; }
        .hero-info { margin-top: 12px; font-size: 16px; line-height: 1.55; }
        .hero-info span.line { display: block; }
        @media (max-width: 359px) { .hero-line { font-size: 34px; } .hero-line :is(.l-en, .l-zh, .l-lo):not(.l-th) { font-size: 28px; } }
        @media (max-height: 600px) and (max-width: 899px) { .hero-text { padding-top: 64px; padding-bottom: 12px; } .hero-line { font-size: 34px; } .hero-line :is(.l-en, .l-zh, .l-lo):not(.l-th) { font-size: 28px; } .hero-sub { font-size: 16px; margin-top: 4px; } }
        @media (min-width: 600px) and (max-width: 899px) { .hero-btns { max-width: 460px; } .hero-line { font-size: 48px; } }
        @media (min-width: 900px) {
            .hero { padding-left: max(var(--gutter), calc((100% - 1120px) / 2)); grid-template-columns: minmax(0, 4.6fr) minmax(0, 7.4fr); grid-template-rows: 1fr 1fr; grid-template-areas: "text photo" "acts photo"; column-gap: 40px; }
            .hero-photo { height: clamp(480px, calc(100svh - 124px), 700px); }
            .hero-photo img { object-position: 20% 40%; }
            .hero-text { grid-area: text; padding: 0; color: var(--charcoal); background: none; }
            .hero-line { font-size: clamp(44px, 4.3vw, 62px); }
            .hero-line :is(.l-en, .l-zh, .l-lo):not(.l-th) { font-size: clamp(38px, 3.6vw, 52px); }
            /* 18 equal-width letters: any larger and the English line breaks in two */
            .hero-line .l-en:not(.l-th) { font-size: clamp(30px, 3.1vw, 52px); }
            .hero-sub { margin-top: 14px; font-size: 20px; }
            .hero-acts { padding: 28px 0 0; }
            .hero-btns { display: flex; gap: 12px; }
            .hero-btns .btn { padding-inline: 24px; }
            .hero-info { margin-top: 22px; }
        }
        /* The line is spoken: the first half is there from the first paint, the reply lands after a breath, one chunk at a time.
           Opacity and transform only; the space is reserved, so nothing moves around it. */
        @media (prefers-reduced-motion: no-preference) {
            .story-w { animation: story-say 260ms var(--ease-out) backwards; animation-delay: calc(500ms + var(--w) * 170ms); }
            .story-w:last-child { animation-delay: calc(580ms + var(--w) * 170ms); }
        }
        @keyframes story-say { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }

        /* Openings promised by an ad: the location ad and /cafe */
        .loc-hero { background: var(--plum); color: var(--ivory); }
        .loc-hero-in { padding-block: 28px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
        .loc-hero-title { font-family: var(--font-display); font-size: 32px; font-weight: 700; line-height: 1.35; }
        .loc-hero-sub { font-size: 17px; }
        .loc-hero .btn { margin-top: 10px; background: var(--ivory); color: var(--plum); }
        .loc-hero-photo { width: 100%; height: min(46svh, 420px); object-fit: cover; object-position: 50% 62%; }
        @media (min-width: 900px) {
            .loc-hero-title { font-size: 46px; }
            .loc-hero-in { padding-block: 56px; }
            .loc-hero.with-photo { display: grid; grid-template-columns: minmax(0, 6fr) minmax(0, 6fr); padding-left: max(var(--gutter), calc((100% - 1120px) / 2)); }
            .loc-hero.with-photo .loc-hero-photo { grid-column: 2; grid-row: 1; height: 520px; }
            .loc-hero.with-photo .wrap { grid-column: 1; grid-row: 1; margin: 0; padding-left: 0; justify-content: center; }
        }

        /* ─── SIGNATURE DISHES ─── */
        .sig-strip { display: flex; gap: 12px; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: var(--gutter); scrollbar-width: none; overscroll-behavior-x: contain; }
        .sig-strip::-webkit-scrollbar { display: none; }
        .sig { flex: 0 0 80%; scroll-snap-align: start; }
        .sig-photo { aspect-ratio: 4 / 5; }
        .sig-body { padding-top: 16px; }
        .sig-name { font-size: 20px; font-weight: 600; line-height: 1.45; }
        .sig-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 16px; margin-top: 4px; }
        .sig-price { font-size: 20px; }
        .sig-say { margin-top: 8px; font-size: 16px; }
        .sig-more { margin-top: 20px; }
        @media (min-width: 600px) { .sig { flex-basis: 44%; } }
        /* Desktop: the first dish is the big one. Photos share a bottom edge, words start on one line (subgrid) */
        @media (min-width: 900px) {
            .sig-strip { display: grid; grid-template-columns: minmax(0, 1.36fr) minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: auto auto; column-gap: 32px; overflow: visible; }
            .sig { display: grid; grid-row: span 2; grid-template-rows: subgrid; }
            .sig-photo { align-self: end; }
            .sig-name { font-size: 24px; }
        }

        /* Heat meter: three cells and a word */
        .heat { display: inline-flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; line-height: 1.6; color: var(--plum); white-space: nowrap; }
        .heat-cells { display: inline-flex; gap: 3px; }
        .heat-cells i { width: 12px; height: 6px; background: currentColor; opacity: 0.18; }
        .heat-cells i.on { opacity: 1; }
        .heat.h0 { color: var(--olive); }

        /* ─── REVIEW: a guest's own words, the one plum field ─── */
        .said { margin-top: var(--section); background: var(--plum); color: var(--ivory); }
        .said-words { padding-block: 56px 40px; }
        .said-text { font-family: var(--font-display); font-size: 32px; line-height: 1.5; }
        .said-text .nb { display: block; }
        .said-text .nb + .nb { padding-left: 0.6em; }
        html:is([lang="en"], [lang="zh-Hans"]) .said-text { font-size: 28px; }
        .said-by { margin-top: 16px; color: var(--on-plum); }
        .said .link { margin-top: 4px; }
        .said-photo { position: relative; }
        .said-photo img { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; object-position: 50% 60%; background: var(--plum-2); }
        .said-photo figcaption { padding: 10px var(--gutter) 20px; font-size: 14px; color: var(--on-plum); }
        @media (min-width: 600px) and (max-width: 899px) { .said-in { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: center; } }
        @media (min-width: 900px) {
            .said-in { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); align-items: center; max-width: 1200px; margin-inline: auto; padding: 72px var(--gutter); column-gap: 48px; }
            .said-words { padding: 0; }
            .said-text, html:is([lang="en"], [lang="zh-Hans"]) .said-text { font-size: 48px; line-height: 1.45; }
            .said-by { margin-top: 24px; }
            .said-photo img { aspect-ratio: 4 / 5; }
            .said-photo figcaption { padding: 12px 0 0; }
        }

        /* ─── MOODS ─── */
        .mood-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .mood { display: flex; flex-direction: column; background: var(--ivory-2); transition: background-color 180ms ease, color 180ms ease, transform 160ms var(--ease-out); }
        .mood:active { transform: scale(0.98); }
        .mood img { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; background: var(--warm); }
        .mood-text { flex: 1; padding: 10px 12px 14px; }
        .mood-name { display: block; text-wrap: balance; font-size: 17px; font-weight: 600; line-height: 1.5; }
        .mood-sub { display: block; font-size: 15px; line-height: 1.5; color: var(--muted); }
        .mood[aria-selected="true"] { background: var(--plum); color: var(--ivory); }
        .mood[aria-selected="true"] .mood-sub { color: var(--on-plum); }
        /* All lists share one grid cell, so switching never changes the height */
        .mood-lists { display: grid; margin-top: 12px; }
        .mood-list { align-content: start; grid-area: 1 / 1; visibility: hidden; opacity: 0; }
        .mood-list[data-on] { visibility: visible; opacity: 1; transition: opacity 260ms var(--ease-out); }
        @media (min-width: 900px) {
            .moods-in { display: grid; grid-template-columns: minmax(0, 6.4fr) minmax(0, 5.6fr); grid-template-rows: auto 1fr; column-gap: 56px; }
            .moods-in > .head { grid-column: 2; margin-bottom: 8px; }
            .mood-grid { grid-column: 1; grid-row: 1 / span 2; gap: 16px; }
            .mood-lists { grid-column: 2; margin-top: 0; }
            .mood-lists .item-thumb { width: 124px; height: 124px; }
            .mood-lists .item-name { font-size: 20px; }
            .mood img { aspect-ratio: 5 / 4; }
            .mood-text { padding: 14px 16px 18px; }
            .mood-name { font-size: 20px; }
        }

        /* ─── ATMOSPHERE ─── */
        .air { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .air-0 { grid-column: 1 / -1; aspect-ratio: 1 / 1; margin-inline: calc(-1 * var(--gutter)); width: auto; }
        .air-1 { order: 1; grid-column: 1 / -1; aspect-ratio: 4 / 3; }
        .air-2, .air-3 { aspect-ratio: 3 / 4; }
        .air-foot { margin-top: 16px; }
        @media (min-width: 900px) {
            .air { grid-template-columns: repeat(24, minmax(0, 1fr)); grid-template-rows: minmax(0, 1.16fr) minmax(0, 1fr); gap: 16px; aspect-ratio: 1120 / 660; }
            .air > * { aspect-ratio: auto; height: 100%; }
            .air-0 { grid-column: 1 / span 14; grid-row: 1 / span 2; margin: 0; }
            .air-1 { order: 0; grid-column: 15 / -1; }
            .air-2 { grid-column: 15 / span 5; }
            .air-3 { grid-column: 20 / span 5; }
            .air-1 img { object-position: 50% 40%; }
        }

        /* ─── SETS BY PARTY SIZE ─── */
        .set-tabs { position: relative; display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); background: var(--ivory); border-radius: var(--radius); }
        /* The plum block slides under the chosen party size */
        .set-tabs::before { content: ""; position: absolute; inset: 0 auto 0 0; width: calc(100% / var(--n)); background: var(--plum); border-radius: var(--radius); transform: translateX(calc(var(--i) * 100%)); transition: transform 260ms var(--ease-out); }
        .set-tab { position: relative; min-height: 56px; padding: 8px 4px; text-align: center; font-size: 17px; font-weight: 600; white-space: nowrap; transition: color 200ms ease; }
        .set-tab[aria-selected="true"] { color: var(--ivory); }
        .set-panels { margin-top: 20px; }
        .set-panel { display: grid; grid-template-columns: 1fr 1fr; gap: 24px 12px; }
        .set-panel[hidden] { display: none; }
        .set-panels.switched .set-panel:not([hidden]) { animation: set-in 280ms var(--ease-out); }
        @keyframes set-in { from { opacity: 0; } to { opacity: 1; } }
        .set-photo { aspect-ratio: 1 / 1; }
        .set-body { padding-top: 12px; }
        .set-name { font-size: 17px; font-weight: 600; line-height: 1.45; }
        .set-price { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 10px; margin-top: 2px; }
        .set-price .num { font-size: 24px; line-height: 1.4; }
        .set-pp { font-size: 15px; color: var(--muted); }
        .set-dishes { margin-top: 6px; font-size: 16px; line-height: 1.6; }
        .set-dishes .nb { display: block; white-space: normal; }
        /* Three or more sets: rows on a phone (photo left), columns on a wide screen */
        .set-panel.many { grid-template-columns: 1fr; gap: 16px; }
        .set-panel.many .set { display: grid; grid-template-columns: 124px minmax(0, 1fr); gap: 16px; align-items: start; }
        .set-panel.many .set-body { padding-top: 0; }
        .set-foot { display: flex; flex-wrap: wrap; align-items: center; align-content: start; gap: 4px 16px; margin-top: 28px; }
        .set-foot p { flex-basis: 100%; }
        .set-foot .btn { padding-inline: 16px; }
        @media (min-width: 900px) {
            .sets-in { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); grid-template-rows: auto auto 1fr; column-gap: 64px; }
            .sets-in > * { grid-column: 1; }
            .sets-in > .set-panels { grid-column: 2; grid-row: 1 / -1; margin-top: 0; }
            .set-panel { gap: 32px; }
            .set-panel.many { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; }
            .set-panel.many .set { display: block; }
            .set-panel.many .set-body { padding-top: 12px; }
            .set-name { font-size: 20px; }
        }

        /* ─── MENU ─── */
        .menu-block { margin-top: 48px; }
        .subtitle { font-size: 24px; font-weight: 600; line-height: 1.45; }
        .items { display: grid; grid-template-columns: minmax(0, 1fr); }
        @media (min-width: 900px) { .items.two { grid-template-columns: 1fr 1fr; column-gap: 56px; } }
        .item-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding: 16px 0; border-bottom: 1px solid var(--warm); }
        .items > .item-row:last-child { border-bottom: 0; }
        .item-row.zoomable { cursor: zoom-in; }
        .item-info { flex: 1; min-width: 0; }
        .item-name { font-size: 17px; font-weight: 600; line-height: 1.5; }
        .item-name-th { display: block; font-size: 14px; font-weight: 400; color: var(--muted); }
        .item-desc { margin-top: 2px; font-size: 15px; line-height: 1.6; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
        .modifier-tag { font-weight: 600; color: var(--charcoal); }
        .item-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 0 16px; margin-top: 2px; }
        .item-price { font-size: 17px; }
        .item-zoom { flex-shrink: 0; cursor: zoom-in; }
        .item-thumb { width: 88px; height: 88px; object-fit: cover; background: var(--warm); }

        /* Food cards (owner 2026-11-24): photo, the taste word behind the dish, the dish cut-out in front. Positions are % of the 1080x1446 card. */
        .fc-strip { display: flex; gap: 12px; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: var(--gutter); scrollbar-width: none; overscroll-behavior-x: contain; }
        .fc-strip::-webkit-scrollbar { display: none; }
        .fc-card { position: relative; flex: 0 0 72%; max-width: 320px; aspect-ratio: 1080 / 1446; overflow: hidden; scroll-snap-align: start; background: var(--charcoal); contain: layout paint; }
        .fc-scene { position: absolute; inset: 0; }
        .fc-scene img, .fc-word, .fc-word img, .fc-logo { position: absolute; display: block; max-width: none; }
        .fc-photo, .fc-dish { left: 0; width: 100%; height: auto; }
        .fc-word { left: 0; top: 0; width: 100%; overflow: hidden; }
        .fc-cap { position: absolute; max-width: 62%; color: var(--ivory); font-size: 16px; font-weight: 500; line-height: 1.45; }
        .fc-nb { white-space: nowrap; }
        .fc-vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
        /* A mouse cannot swipe: arrows on mouse screens only */
        .fc-nav-btns { display: none; }
        @media (hover: hover) and (pointer: fine) {
            .fc-nav .meta { display: none; }
            .fc-nav-btns { display: flex; gap: 8px; }
            .fc-nav-btns button { width: 48px; height: 48px; background: var(--ivory-2); text-align: center; font-family: var(--font-mono); font-size: 17px; border-radius: var(--radius); transition: background-color 160ms ease, opacity 160ms ease; }
            .fc-nav-btns button:hover:not(:disabled) { background: var(--warm); }
            .fc-nav-btns button:disabled { opacity: 0.35; cursor: default; }
        }

        .menu-doors { display: grid; gap: 8px; margin-top: 32px; }
        .full-menu-btn, .booklet-btn { width: 100%; min-height: 72px; padding: 12px 20px; display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 17px; font-weight: 600; line-height: 1.5; border-radius: var(--radius); transition: background-color 160ms ease, transform 160ms var(--ease-out); }
        .full-menu-btn { background: var(--plum); color: var(--ivory); }
        .booklet-btn { background: var(--ivory-2); }
        .full-menu-btn:active, .booklet-btn:active { transform: scale(0.99); }
        .full-menu-btn .arrow, .booklet-btn .arrow { font-size: 20px; }
        .door-sub { display: block; font-size: 15px; font-weight: 400; color: var(--on-plum); }
        .booklet-btn .door-sub { color: var(--muted); }
        .full-menu-btn.open { background: var(--ivory-2); color: var(--charcoal); }
        .full-menu-btn.open .door-sub { display: none; }
        @media (min-width: 900px) { .menu-doors { grid-template-columns: 2fr 1fr; gap: 16px; } }
        @media (hover: hover) and (pointer: fine) { .full-menu-btn:not(.open):hover { background: var(--plum-2); } .booklet-btn:hover, .full-menu-btn.open:hover { background: var(--warm); } }

        /* Full menu, drawn by the page script: a category index that sticks while reading, then the dishes */
        .cat-index { position: sticky; top: var(--stick); z-index: calc(var(--z-sticky) - 1); display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; margin-inline: calc(-1 * var(--gutter)); padding: 8px var(--gutter); background: var(--ivory); }
        .cat-index::-webkit-scrollbar { display: none; }
        .cat-chip { flex-shrink: 0; min-height: 48px; padding: 0 16px; font-size: 16px; font-weight: 600; white-space: nowrap; background: var(--ivory-2); border-radius: var(--radius); transition: background-color 160ms ease, color 160ms ease, transform 160ms var(--ease-out); }
        .cat-chip[aria-current="true"] { background: var(--plum); color: var(--ivory); }
        .cat-chip:active { transform: scale(0.97); }
        .section-header.sub { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 36px 0 4px; scroll-margin-top: calc(var(--stick) + 64px); }
        .section-title { font-size: 24px; font-weight: 600; line-height: 1.45; }
        .section-meta { font-size: 14px; color: var(--muted); white-space: nowrap; }
        .full-menu-status { padding: 24px 0; }
        .full-menu-retry { min-height: 48px; margin-left: 8px; padding: 0 16px; font-weight: 600; border: 1px solid var(--charcoal); border-radius: var(--radius); }
        #full-menu-content.opening { animation: menu-open 320ms var(--ease-out); }
        @keyframes menu-open { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
        /* Closing folds the menu up so what follows slides into place instead of jumping (height is set by toggleFullMenu) */
        #full-menu-content.closing { overflow: clip; opacity: 0; transition: height 250ms var(--ease-out), opacity 250ms var(--ease-out); }

        /* ─── PHOTO STRIP: the rest of the shop's photos and guests' own ─── */
        .strip { display: flex; gap: 8px; overflow-x: auto; scroll-snap-type: x proximity; scroll-padding-inline: var(--gutter); scrollbar-width: none; overscroll-behavior-x: contain; }
        .strip::-webkit-scrollbar { display: none; }
        .strip-item { flex: 0 0 auto; width: 200px; scroll-snap-align: start; }
        .strip-item .shot { aspect-ratio: 3 / 4; }
        .strip-item figcaption { padding: 8px 4px 0 0; font-size: 14px; line-height: 1.55; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
        .menu-block .item-desc { -webkit-line-clamp: 2; }
        /* Both photo strips start on the page's left margin and run off the right edge of the screen */
        @media (min-width: 900px) { .fc-strip, .strip { max-width: none; padding-inline: max(var(--gutter), calc((100% - 1120px) / 2)); scroll-padding-inline: max(var(--gutter), calc((100% - 1120px) / 2)); } }
        @media (min-width: 900px) { .strip { gap: 16px; scrollbar-width: thin; padding-bottom: 12px; } .strip::-webkit-scrollbar { display: block; } .strip-item { width: 248px; } }

        /* ─── LOCATION AND VISIT ─── */
        .visit-photo { width: 100%; aspect-ratio: 4 / 5; object-fit: cover; object-position: 50% 0; background: var(--warm); }
        .visit-body { padding-top: 28px; }
        .hours-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 20px; }
        .hours-label { font-weight: 600; }
        .hours-state { display: inline-flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; text-align: right; }
        .hours-state[hidden] { display: none; }
        .hours-state::before { content: ""; width: 8px; height: 8px; flex-shrink: 0; border-radius: 50%; background: var(--olive); }
        .hours-state.closed { color: var(--muted); }
        .hours-state.closed::before { background: var(--muted); }
        /* Open time · timeline · close time. The line between them is the day: filled up to now, a tick at last order */
        .hours-grid { display: grid; grid-template-columns: auto minmax(40px, 1fr) auto; column-gap: 14px; align-items: center; margin-top: 4px; }
        .hg-time { font-size: 38px; font-weight: 600; line-height: 1.3; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
        .hours-main { font-size: 28px; font-weight: 600; line-height: 1.4; }
        .hours-line { position: relative; height: 14px; }
        .hours-line::before { content: ""; position: absolute; inset: 6px 0 auto; height: 2px; background: var(--warm); }
        .hl-fill { position: absolute; inset: 6px 0 auto; height: 2px; background: var(--plum); transform-origin: left center; transform: scaleX(var(--p, 0)); transition: transform 260ms var(--ease-out); }
        .hl-last { position: absolute; top: 2px; left: calc(var(--l, 0) * 100%); width: 2px; height: 10px; margin-left: -1px; background: var(--muted); }
        .hl-now { position: absolute; inset: 0; transform: translateX(calc(var(--p, 0) * 100%)); transition: transform 260ms var(--ease-out); opacity: 0; }
        .hl-now > span { position: absolute; left: -4px; top: 3px; width: 8px; height: 8px; border-radius: 50%; background: var(--plum); }
        .hours-line.live .hl-now { opacity: 1; }
        .hours-line.closed .hl-fill, .hours-line.closed .hl-now { opacity: 0; }
        /* Live countdown in the last hour: each digit is a 0-9 strip that slides, no layout shift */
        .hours-count { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; margin-top: 4px; }
        .hours-count[hidden], .hc-unit[hidden] { display: none; }
        .hc-time { display: inline-flex; align-items: flex-end; font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1; }
        .hc-d { display: inline-block; height: 1em; overflow: hidden; }
        .hc-strip { display: flex; flex-direction: column; transition: transform 180ms var(--ease-out); }
        .hc-strip > span { display: block; height: 1em; line-height: 1; text-align: center; }
        .hc-sep { padding: 0 1px; transform: translateY(-0.04em); }
        .hc-unit { font-weight: 600; }
        .hc-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
        .visit-facts { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 20px; margin-top: 20px; }
        .visit-facts dt { color: var(--muted); }
        .visit-facts dd { font-weight: 600; }
        .visit-where .nb { display: block; white-space: normal; }
        .visit-facts dd a { display: inline-block; margin-block: -12px; padding-block: 12px; text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 5px; }
        .visit-addr { margin-top: 16px; max-width: 34em; }
        .visit-btns { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 8px; margin-top: 24px; }
        .visit-btns .btn { padding-inline: 8px; }
        @media (min-width: 600px) {
            .visit-in { display: grid; grid-template-columns: minmax(0, 6fr) minmax(0, 6fr); align-items: center; max-width: calc(1120px + 2 * var(--gutter)); margin-inline: auto; padding-inline: var(--gutter); column-gap: 32px; }
            .visit-body { padding: 0; }
        }
        @media (min-width: 900px) { .visit-in { column-gap: 72px; } .hg-time { font-size: 52px; } .visit-btns { display: flex; gap: 12px; } .visit-btns .btn { padding-inline: 24px; } }

        /* ─── CONTACT ─── */
        .rows { display: grid; }
        .row-link { min-height: 68px; padding: 10px 0; display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 17px; font-weight: 600; line-height: 1.5; border-bottom: 1px solid var(--warm); transition: transform 160ms var(--ease-out); }
        .rows > :last-child { border-bottom: 0; }
        .row-sub { display: block; font-size: 15px; font-weight: 400; color: var(--muted); }
        .row-link .arrow { color: var(--muted); transition: transform 160ms var(--ease-out); }
        .row-link:active { transform: scale(0.99); }
        @media (min-width: 600px) { .rows { grid-template-columns: 1fr 1fr; column-gap: 56px; } .rows > :nth-last-child(2):nth-child(odd) { border-bottom: 0; } }
        @media (hover: hover) and (pointer: fine) { .row-link:hover .arrow { transform: translateX(4px); } }

        /* ─── FOOTER ─── */
        footer { margin-top: var(--section); padding-block: 56px calc(var(--bar-h) + env(safe-area-inset-bottom) + 40px); background: var(--plum); color: var(--ivory); }
        .footer-brand { font-family: var(--font-display); font-size: clamp(44px, 11vw, 104px); line-height: 1.2; }
        .footer-sub { margin-top: 8px; font-size: 17px; }
        .footer-seo { margin-top: 24px; max-width: 46em; font-size: 15px; line-height: 1.7; color: var(--on-plum); }
        .footer-copy { margin-top: 24px; font-size: 14px; color: var(--on-plum); }

        /* ─── BOTTOM BAR (phones and tablets) ─── */
        .sticky-bar { position: fixed; inset: auto 0 0; z-index: var(--z-bar); background: var(--ivory); border-top: 1px solid var(--warm); padding-bottom: env(safe-area-inset-bottom); transition: transform 260ms var(--ease-out), visibility 0s; }
        /* While the hero's own two buttons are on screen the bar waits below the edge (page script; without script it is always there) */
        .js .sticky-bar.at-hero { transform: translateY(110%); visibility: hidden; transition: transform 200ms var(--ease-out), visibility 0s 200ms; }
        .sticky-inner { max-width: 640px; margin-inline: auto; display: grid; grid-template-columns: minmax(0, 45fr) repeat(3, minmax(0, 18.3fr)); }
        .sticky-btn { min-height: var(--bar-h); padding: 6px 2px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; text-align: center; font-size: 14px; font-weight: 600; line-height: 1.5; white-space: nowrap; transition: background-color 160ms ease, transform 160ms var(--ease-out); }
        .sticky-btn:active { transform: scale(0.96); }
        .sticky-map { flex-direction: row; gap: 10px; font-size: 17px; background: var(--plum); color: var(--ivory); }
        .sticky-map:active { transform: none; background: var(--plum-2); }
        .sticky-map .icon { width: 24px; height: 24px; }
        .sticky-btn[aria-expanded="true"] { background: var(--ivory-2); }
        @media (max-width: 379px) { .sticky-btn:not(.sticky-map) { font-size: 13px; } }
        @media (min-width: 900px) { .sticky-bar { display: none; } }

        /* ─── MODALS ─── */
        .modal { display: none; position: fixed; inset: 0; z-index: var(--z-modal); background: var(--scrim); color: var(--ivory); align-items: center; justify-content: center; padding: 16px; }
        .modal.open { display: flex; animation: modal-in 200ms var(--ease-out); }
        .modal.open .modal-content { animation: modal-pic 260ms var(--ease-out); }
        .modal-content { max-width: 92vw; max-height: 82vh; object-fit: contain; }
        .modal-close { position: absolute; top: max(16px, env(safe-area-inset-top)); right: 16px; min-height: 48px; padding: 8px 20px; font-weight: 600; background: var(--ivory); color: var(--charcoal); border-radius: var(--radius); }
        .modal-stack { display: flex; flex-direction: column; align-items: center; gap: 12px; max-width: 92vw; }
        .booklet-nav { display: flex; align-items: center; gap: 16px; }
        .booklet-nav button { min-height: 48px; padding: 8px 16px; font-weight: 600; }
        @keyframes modal-in { from { opacity: 0; } to { opacity: 1; } }
        @keyframes modal-pic { from { opacity: 0; transform: scale(0.97); } to { opacity: 1; transform: none; } }
        /* Closing is quicker than opening; hideModal() drops the class after 120ms */
        .modal.closing { display: flex; pointer-events: none; animation: modal-out 120ms var(--ease-out) forwards; }
        @keyframes modal-out { to { opacity: 0; } }

        /* ─── MOTION ON SCROLL ─── */
        /* Classes are added by script, only to things below the first screen: without script everything is simply there */
        .rise { opacity: 0; transform: translateY(12px); }
        .rise.in { opacity: 1; transform: none; transition: opacity 320ms var(--ease-out) var(--d, 0ms), transform 320ms var(--ease-out) var(--d, 0ms); }
        .shot.rise { transform: none; }
        .shot.rise img { transform: scale(1.05); }
        .shot.rise.in img { transform: none; transition: transform 400ms var(--ease-out) var(--d, 0ms); }
        .shot img.img-wait { opacity: 0; }

        @media (prefers-reduced-motion: reduce) {
            html { scroll-behavior: auto; }
            *, *::before, *::after { transition-duration: 0ms !important; transition-delay: 0ms !important; animation-duration: 0ms !important; animation-delay: 0ms !important; }
        }
`
