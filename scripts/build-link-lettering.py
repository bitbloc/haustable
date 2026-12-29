"""Turns the big words on the /link opening into SVG outlines (api/_link-lettering.js).

The words are lettering, like the words on the food cards: outlines in the page need no webfont, so they are right on the
first paint and each letter can move by itself. The typeface is the shop's own HAUSWORK SLAB Mono, the one on its posters.
The font file itself is not in this repo.

Run it again when the words change:  python scripts/build-link-lettering.py <path to HAUSWORK-SLAB-Mono-Regular.ttf>
Needs: pip install fonttools uharfbuzz
"""
import json
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.basePen import BasePen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

W = 2000        # every block is this wide; the page scales it (whole numbers here are finer than a phone's pixels)
TRACK = -0.05   # the posters set the mono a little tighter than its own spacing
SIDE = 0.12     # most white (of a cell) a letter may keep on each side: เ and the full stop sit in wide cells and would read as a space
SIDE_BY_LETTER = {'เ': 0.04}  # one stem with open space beside it: it needs even less to look evenly set
# `say` is there from the first paint, `reply` lands a beat later. fit: each line fills the width by itself.
WORDS = {
    'th': {'fit': True, 'say': ['จริตจัด'], 'reply': ['รสชัดเจน']},
    'en': {'fit': False, 'say': ['BIG', 'ATTITUDE.'], 'reply': ['BOLD', 'FLAVOUR.']},
}

path = sys.argv[1]
tt = TTFont(path)
glyphs = tt.getGlyphSet()
order = tt.getGlyphOrder()
upem = tt['head'].unitsPerEm
hbfont = hb.Font(hb.Face(hb.Blob.from_file_path(path)))


def side_trim(name):
    """White to take off the left and right of a letter that is narrow for its cell."""
    pen = BoundsPen(glyphs)
    glyphs[name].draw(pen)
    adv = tt['hmtx'][name][0]
    most = adv * next((v for c, v in SIDE_BY_LETTER.items() if tt.getBestCmap()[ord(c)] == name), SIDE)
    return max(0, pen.bounds[0] - most), max(0, adv - pen.bounds[2] - most)


def letters(text):
    """[[(glyph, x, y), ...] per letter]: a Thai consonant keeps its vowel and tone marks."""
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(hbfont, buf, {})
    out, x, trim = [], 0, 0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        name = order[info.codepoint]
        if pos.x_advance:
            left, right = side_trim(name)
            x += (TRACK * pos.x_advance if out else 0) - trim - left
            trim = right
            out.append([])
        out[-1].append((name, x + pos.x_offset, pos.y_offset))
        x += pos.x_advance
    return out


def bounds(line):
    boxes = []
    for glyph, x, y in (g for letter in line for g in letter):
        pen = BoundsPen(glyphs)
        glyphs[glyph].draw(pen)
        b = pen.bounds
        boxes.append((b[0] + x, b[1] + y, b[2] + x, b[3] + y))
    return min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)


class RelativePath(BasePen):
    """Whole numbers, each measured from the point before it: about half the bytes of absolute coordinates."""
    def __init__(self):
        super().__init__(glyphs)
        self.d, self.at, self.cmd = '', (0, 0), ''

    def put(self, cmd, *points):
        pts = [(round(x), round(y)) for x, y in points]
        if cmd == 'l' and pts[0] == self.at:
            return
        nums = [v for x, y in pts for v in (x - self.at[0], y - self.at[1])]
        text = ''.join((' ' if i and n >= 0 else '') + str(n) for i, n in enumerate(nums))
        if cmd != self.cmd:
            self.d += cmd
        elif nums[0] >= 0:
            self.d += ' '
        self.d += text
        self.at, self.cmd = pts[-1], cmd

    def _moveTo(self, p):
        self.cmd = ''
        self.start = (round(p[0]), round(p[1]))
        self.d += f'M{self.start[0]} {self.start[1]}'
        self.at = self.start

    def _lineTo(self, p):
        self.put('l', p)

    def _curveToOne(self, a, b, c):
        self.put('c', a, b, c)

    def _qCurveToOne(self, a, b):
        self.put('q', a, b)

    def _closePath(self):
        self.d += 'z'
        self.at, self.cmd = self.start, ''


def draw(line, scale):
    x0, y0, x1, y1 = bounds(line)
    left = (W - (x1 - x0) * scale) / 2 - x0 * scale
    top = y1 * scale
    paths = []
    for letter in line:
        pen = RelativePath()
        for glyph, x, y in letter:
            glyphs[glyph].draw(TransformPen(pen, (scale, 0, 0, -scale, left + x * scale, top - y * scale)))
        paths.append(pen.d)
    return {'h': round((y1 - y0) * scale + 0.5), 'd': paths}


out = {}
for lang, w in WORDS.items():
    lines = {part: [letters(t) for t in w[part]] for part in ('say', 'reply')}
    widths = [bounds(l)[2] - bounds(l)[0] for part in lines.values() for l in part]
    out[lang] = {part: [draw(l, W / (bounds(l)[2] - bounds(l)[0]) if w['fit'] else W / max(widths)) for l in ls]
                 for part, ls in lines.items()}

target = Path(__file__).resolve().parent.parent / 'api' / '_link-lettering.js'
target.write_text(
    '// Outlines of the big words on the /link opening, one path per letter, drawn on a width of 2000.\n'
    '// Made by scripts/build-link-lettering.py from the shop\'s poster typeface; do not edit by hand.\n'
    '// The leading underscore keeps Vercel from treating this file as a function.\n'
    f'export const LETTERING = {json.dumps(out, separators=(",", ":"))}\n', encoding='utf-8')
print(target, target.stat().st_size, {k: {p: [l['h'] for l in v[p]] for p in v} for k, v in out.items()})
