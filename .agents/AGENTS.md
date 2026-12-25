# UI/UX Design System: Thai Twist Modern (brand v2)

Single source of truth for colour, type, size and motion. Code mirrors it in `src/index.css` (React, Tailwind v4 `@theme`) and the `:root` block of `api/_link-styles.js` (/link, with its own values: §11). Change the values here first, then in those two places.

### 1. Style
- **Thai twist modern**: clean, functional, bold. Thai-first labels (English second, smaller). No decorative ornament.
- **Utility first**: structure exists only to clarify what belongs together. No decorative frames, phone mock-ups, or lines that carry no meaning.
- **Spacing**: padding, gaps and margins on a 4px / 8px scale. Clean grid alignment.
- **Headings are upright**. Never italic.

### 2. Colour tokens (OKLCH in code, hex kept in comments)

Converted exactly from the brand hex values. Neutrals are tinted toward plum (hue 348) or are charcoal.

| Token | Hex | OKLCH | Use |
|---|---|---|---|
| `brand.plum` `--brand-plum` | `#41032A` | `oklch(25.18% 0.1001 348.33)` | Signature: header, hero / splash, login backgrounds, focus ring, secondary buttons |
| `--brand-plum-2` | `#571C3E` | `oklch(33.03% 0.0965 348.04)` | Raised surface / secondary button on plum |
| `--brand-plum-3` | `#6E3855` | `oklch(41.92% 0.0851 347.97)` | Hover and dividers on plum (not for text) |
| `--on-plum-2` | `#D0B5C1` | `oklch(79.98% 0.0348 349.28)` | Secondary text on plum |
| `--action-primary` | `#1A1A1A` | `oklch(21.78% 0 0)` | ONE primary action per screen: charcoal fill, cream text (`--on-action`) |
| `--action-primary-hover` | `#292527` | `oklch(26.96% 0.0069 345.80)` | Pressed / hover primary |
| `charcoal` `--charcoal` | `#1A1A1A` | `oklch(21.78% 0 0)` | Ink on light surfaces; POS / bar dark theme background |
| `--charcoal-2` | `#292527` | `oklch(26.96% 0.0069 345.80)` | Dark theme raised surface |
| `--charcoal-3` | `#393436` | `oklch(33.10% 0.0078 351.28)` | Dark theme hover / pressed |
| `cream` `--cream` | `#F6F2EA` | `oklch(96.20% 0.0115 84.58)` | HR app and customer light theme surface; text on plum / charcoal |
| `--paper-2` | `#ECE4E7` | `oklch(92.60% 0.0095 352.37)` | Elevated light surface |
| `--paper-3` | `#E3D9DE` | `oklch(89.47% 0.0128 345.51)` | Image placeholders |
| `--rule` | `#D4CBCF` | `oklch(85.05% 0.0113 348.48)` | 1px dividers on light surfaces |
| `--neutral` | `#635B5F` | `oklch(48.01% 0.0120 345.78)` | Labels, helper text |
| `--muted` | `#524A4E` | `oklch(41.84% 0.0124 345.90)` | Secondary text |
| `--dark-muted` | `#BEB4B9` | `oklch(77.97% 0.0133 345.58)` | Secondary text on charcoal |
| `--dark-rule` | `#474043` | `oklch(37.96% 0.0107 349.77)` | Dividers on charcoal |
| `error.red` `--error-red` | `#B42318` | `oklch(50.03% 0.1821 29.51)` | Errors and destructive actions ONLY |

**Rules**
- **Primary action** is charcoal with cream text, one per screen. Lime / neon (`#D0E020`, `#DFFF00`) is retired: too loud for the brand (owner, 2026-11-17). Do not reintroduce neon accents.
- **Secondary actions** are plum fills (cream text) or 1px outlines (charcoal or plum). On a plum surface the primary charcoal button still reads (cream label 15.59:1); keep it full-width or clearly sized so it does not sink into the plum.
- **Red** only for errors and destructive actions. Required-field marks, prices, spice and "last order" notes are plum or charcoal.
- **No pure white or black** except charcoal `#1A1A1A`, which is part of the brand.
- **Third-party buttons** follow the brand: LINE chat buttons are plum secondaries like the rest (owner decision 2026-11-17), the label says "LINE". Only a payment method's own selector keeps its mark colour (e.g. TrueMoney orange) so people can find it.
- **`hausmade.*` namespace** (`--hausmade-orange #FF5A00`, `--hausmade-blue #0047AB`, `--hausmade-green #32CD32`, `--hausmade-dark #2A2A2A`) is ONLY for HAUSMADE products and loyalty / KEYTAG surfaces, never general UI.

**Contrast (WCAG 2.x, computed from the hex values; every text pair must be at least 4.5:1)**

| Text on surface | Ratio |
|---|---|
| charcoal on cream | 15.59:1 |
| charcoal on paper-2 | 13.94:1 |
| muted on cream | 7.68:1 |
| muted on paper-2 | 6.87:1 |
| neutral on cream | 5.89:1 |
| neutral on paper-2 | 5.27:1 |
| neutral on paper-3 | 4.78:1 |
| plum on cream | 14.79:1 |
| plum on paper-2 | 13.23:1 |
| cream on plum | 14.79:1 |
| cream on plum-2 | 11.46:1 |
| on-plum-2 on plum | 8.70:1 |
| on-plum-2 on plum-2 | 6.74:1 |
| cream on action-primary-hover | 13.55:1 |
| error-red on cream | 5.89:1 |
| cream on error-red | 5.89:1 |
| cream on charcoal | 15.59:1 |
| cream on charcoal-2 | 13.55:1 |
| dark-muted on charcoal | 8.63:1 |
| dark-muted on charcoal-2 | 7.50:1 |

### 3. Type
- **SOV_monomon**: headlines only (page and section titles, hero lines). Self-hosted subset `public/fonts/sov-monomon-*.woff2`; the only font the React app preloads. It has one weight (400): never ask for bold (the `@font-face` covers 100-900 so the browser never fakes a bold).
- **IBM Plex Sans Thai**: all readable Thai and body text, buttons, item names. Self-hosted woff2, split into Thai and Latin subsets per weight in use.
- **DM Mono** (400, 500): Latin labels and numbers: prices, times, totals, counts, codes. Self-hosted woff2.
- No other families in product UI (no Geist, Switzer, Cabinet Grotesk, Inter, Space Mono, Instrument Serif). Bergen Mono is not used anywhere.
- Every webfont uses `font-display: swap`. Hero / LCP content never waits on a webfont.
- `/link` (the ads page) preloads no font: its `@font-face` rules live in `public/fonts/link-fonts.css`, linked without blocking, so font files start after the first paint. Measured 2026-11-17 (Lighthouse mobile, 3 runs): inline `@font-face` moved FCP from ~1.0s to ~1.8s, and a SOV_monomon preload alone cost ~200ms of LCP by competing with the LCP photo.

### 4. Sizes
- Body text at least 16px, POS included.
- Totals at least 24px.
- Tap targets at least 48px; POS buttons 56-64px.
- Thai line-height 1.5-1.6 (tone marks and upper/lower vowels need the room; never clip with tight line-height, fixed heights or `overflow: hidden`).

### 5. Motion
- 120-180ms, `transform` and `opacity` only (never height, margin or layout properties).
- No bounce or overshoot. Nothing loops (no pulsing, no ticking every second unless it is the last minutes of a real countdown).
- **One exception: the customer display background** (`src/pos/CfdMotif.jsx`, owner decision 2026-11-17). On idle, Southern-Thai words ("หรอย", "จังฮู้", "จริตจัด", "ใต้ชัดๆ") ride four thin plum lines around the ในบ้าน wordmark; in use, one small dot rides each line behind the cards. It loops slowly (13-23 s per pass), moves only by CSS `transform` keyframes so the compositor runs it (measured ~0% main thread with the CPU throttled 6x; SVG `animateMotion` was ~35%), and rests still under `prefers-reduced-motion`. No shadows, filters or icons on the riders. Nowhere else loops.
- **The opening line of `/link`** (`STORY` in `api/link.js`, owner request 2026-12-25) is written as the shop talking. The first half is on screen from the first paint; the reply follows after about 0.6 s in three spoken chunks (each 180 ms, opacity and an 8px rise, CSS only). It plays once, reserves its space, and is simply there under `prefers-reduced-motion`. Each language has its own line, not a literal translation. No other text on the page enters this way.
- **Exception: /link showcase motion** (owner decision 2026-11-24, `api/link.js`). One place may run longer, because it shows food rather than answers a tap on a control:
  - **Food cards**: the taste word rises behind the dish when a card is in view (0.4-0.87 s per letter group by tempo) and folds back when it leaves (0.32 s); the scene pushes in 1 → 1.035 over 6 s. Only on swipe or scroll, never by itself.
  - It uses Motion (motion.dev, `motion/mini`, WAAPI) loaded on demand, runs on the compositor (`transform`, `opacity`), never on the first paint, and is still under reduced motion.
- Always honour `prefers-reduced-motion: reduce` (no motion, instant state changes).
- The first paint is never animated.

### 6. Thai Thermal Receipt Printing Rules (ESC/POS & TIS-620)
- **Thermal Printhead Grid Alignment (Visual Graphemes)**: On Sunmi built-in and modern ESC/POS thermal printers with Thai TIS-620 font renderers, combining Thai vowels and tone marks (ิ, ี, ึ, ื, ุ, ู, ่, ้, ๊, ๋, ั, ็, ์) stack vertically on top of/below base consonants and consume zero horizontal character cells. Tabular grids (such as Sales Report slips with `รายการ`, `จำนวน`, `ยอดเงิน`) must calculate column widths and padding using visual graphemes (`splitPrinterGraphemes(str).length` / `visualGraphemes: true`) rather than naive byte length. This prevents jagged/wavy columns caused by differing counts of combining marks.
- **Single-Line Table Rows & Zero Text-Drop**: Table item names in multi-column grids must be kept to a single line using `formatReportItemName` and safe Thai grapheme truncation (`sliceThai`). Redundant English subtitles (e.g., `(Main Dishes)`, `(Rice Bowl)`) and bulky variant tags must be stripped so the base Thai name fits comfortably within its allocated column width (e.g. 20 cells for 36-col paper) without wrapping or dropping characters down to a second line.
- **Safe Column Limits (`maxCols`)**: Use `maxCols = 36` for 80mm thermal paper rolls (and `maxCols = 26` for 58mm rolls) to guarantee zero right-edge text clipping across all thermal printer hardware models (Sunmi built-in, Epson, Xprinter).
- **Shift Metadata Separation**: In report slips, shift metadata (date, time, staff name) must be output on individual dedicated lines (`เปิดรอบ`, `ปิดรอบ`, `พนักงาน`) to avoid awkward mid-word line breaking (such as staff names splitting across lines).
- **Kitchen & Bar Slip Separation**: Kitchen (Food) items and Bar (Drink) items must be printed as separate slips (`activeTab === 'kitchen'` and `activeTab === 'bar'`). Each slip **MUST include its own full header ticket** (`KITCHEN ORDER` / `BAR ORDER`, table name, queue #, order time, staff name) so both kitchen and bartender staff have complete order metadata.
- **Clean Slip Aesthetics & No Asterisks (`*`)**: Thermal receipts and order slips must follow a clean, minimalist Rams aesthetic. Never use decorative asterisks (such as `*** ONLINE PICKUP ORDER ***` or `***`) in header titles, banners, or divider text as it distorts alignment and looks tacky. Use bold styling (`.bold(true)` / `font-bold`), uppercase typography, or size adjustments (`.size(1, 1)` / `.size(0, 0)`) for emphasis instead.

### 7. Proactive Engineering & Advisory Principle
- **Do Not Blindly Follow Instructions Literally**: When the user requests a change or suggests parameter adjustments (e.g., margins, line widths, feed lines, cut commands), ALWAYS analyze the engineering trade-offs first. Recommend the best technical solution and explain potential side-effects (such as paper stubs, uneven margins, or right-edge clipping) instead of blindly executing literal requests to extreme values.

### 8. Hallmark Anti-AI-Slop & Zero-Icon Designer Discipline
- **Zero-Icon Priority**: Avoid decorative icons, emojis, or arbitrary vector badges. Rely strictly on pure typography, deliberate whitespace, monospace tags (`font-mono`), and clean border enclosures (`border-[var(--rule)]`).
- **Designer Handcrafted Touch**: Every modal, card, or panel must feel handcrafted by a high-end human designer — clear visual hierarchy, upright headings, subtle micro-interactions, no generic boilerplate visuals or AI Tells.
- **Hallmark Pre-Emit Critique**: All UI components must satisfy Hallmark anti-slop rules (`/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 */`).

### 9. Neo-Brutalist Structural Grid (Tabular Layout)
- **Structural Headers & Tabular Layout**: When designing navigation bars, headers, or footers, prefer a brutalist tabular layout over floating pills. Use full-bleed container blocks divided strictly by 1px solid borders (`border-[var(--color-rule)]`).
- **Cellular Division**: Treat header sections (Logo, Nav Links, CTAs, Status Indicators) as distinct CSS flex/grid cells with explicit vertical/horizontal borders separating them. 
- **Banners**: Important states and marquees use a plum banner with cream text. No neon yellow.
- **CTAs**: The primary CTA is charcoal with cream text and fills its grid cell. Secondary CTAs are plum (cream text) or a 1px outline. One primary per screen.

### 10. Back-Office Audit & Reporting Policy (Mobile & Desktop)
- **Digital Sharing & Export Priority (Export PNG / PDF)**: In all back-office management interfaces (`/admin`, `AdminDashboard`, `AdminShiftsLedgerTab`, `DailySummarySlipModal`), operators and business owners access reports from personal smartphones and desktop laptops/PCs where physical thermal receipt printers (Sunmi, ESC/POS) are NOT attached.
- **Zero Thermal Print Action in Back-Office**: Do NOT place physical ESC/POS thermal printer buttons (`พิมพ์สลิป` / `PrinterIcon`) in the back-office views. Physical thermal printing is strictly reserved for front-desk point-of-sale terminals (`/pos`).
- **Standard Back-Office Actions**: Always provide digital export and sharing actions instead:
  - **Save PNG Slip**: Download full-height unconstrained PNG image via detached offscreen clone (`exportFullSlipImage`).
  - **Copy Image (LINE / Chat)**: Copy PNG image directly to clipboard for instant forwarding into LINE / messaging apps.
  - **PDF Export**: Clean vector document format or print preview for accounting and bookkeeping archives.

### 11. /link Destination Page (owner brief 2026-12-25)

`/link` and `/cafe` (`api/link.js`, styles in `api/_link-styles.js`) are the shop's public page: a reader should want to come and eat within three seconds. They follow this section where it differs from the rest of this file. Every other screen keeps the rules above.

- **Palette**: warm ivory `#F6F2E9` (about 70% of the page), ivory step `#ECE6DA`, warm grey `#D8D2C8`, soft charcoal `#22201E` for text, deep plum `#400529`, muted olive `#506044` only for "open now" and "not spicy". Colour comes from the food photos. Contrast on ivory: charcoal 14.53:1, secondary text `#5B554E` 6.59:1, olive 6.07:1, plum 14.78:1.
- **Primary action** is plum with ivory text (not charcoal), one per screen: "นำทางมาที่ร้าน". Secondary actions are a 1px charcoal outline or an underlined link. While the opening's own buttons are on screen, the bottom bar waits below the edge and the header's map button is an outline.
- **Photos**: only the shop's own real photos (or a guest's own photo, labelled as such). Never a generated dish. Develop exposure and warmth only. The hero is the southern Thai table (คั่วกลิ้งผักแนม in front); the shop front at dusk belongs to the visit section. No plum gradient over food: a neutral dark scrim, only under the hero's words.
- **Own photo files** live in `public/assets/link/<yyyy-mm>/` as AVIF with one WebP fallback. That path is cached for a year, so a changed photo gets a new folder.
- **Order**: header (64px on phones), hero, three signature dishes, a guest's review, mood doors, atmosphere, sets by party size, menu, photo strip, visit, contact.
- **Prices, names and spice levels always come from the menu data.** Reviews are quoted word for word; no invented scores or counts.
- **Type**: hero line 40px on phones, section titles 28px (42px from 900px), body 16-19px. Emoji and `*` typed into menu names are left out on this page.
- **Wide screens**: content column 1120px, split compositions; photos and strips may run off the right edge.
- **Line icons** are allowed in two places: the bottom bar and the language button.
- **Motion**: sections rise 12-16px with a fade over 250-400ms, once, below the first screen only. Nothing plays by itself.
