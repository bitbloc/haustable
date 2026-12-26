/**
 * PixelNumber.jsx
 * Score digits drawn on the same pixel grid as the games.
 * The pixel webfont is only for titles: its 5 reads as an S.
 */
import React from 'react';

const DIGITS = {
  0: '.####. ###### ##..## ##..## ##..## ##..## ##..## ###### .####.',
  1: '..##.. .###.. ####.. ..##.. ..##.. ..##.. ..##.. ###### ######',
  2: '.####. ###### ##..## ....## ...##. ..##.. .##... ###### ######',
  3: '.####. ###### ##..## ....## ..###. ....## ##..## ###### .####.',
  4: '...### ..#### .##.## ##..## ##..## ###### ###### ....## ....##',
  5: '###### ###### ##.... #####. ###### ....## ##..## ###### .####.',
  6: '.####. ###### ##.... #####. ###### ##..## ##..## ###### .####.',
  7: '###### ###### ....## ...##. ...##. ..##.. ..##.. ..##.. ..##..',
  8: '.####. ###### ##..## ###### .####. ##..## ##..## ###### .####.',
  9: '.####. ###### ##..## ##..## ###### .##### ....## ###### .####.'
};
const DIGIT_W = 6;
const DIGIT_H = 9;

function digitsPath(text) {
  let d = '';
  [...text].forEach((digit, i) => {
    DIGITS[digit].split(' ').forEach((row, y) => {
      [...row].forEach((cell, x) => {
        if (cell === '#') d += `M${i * (DIGIT_W + 1) + x} ${y}h1v1h-1z`;
      });
    });
  });
  return d;
}

/** `pixel` is the size of one art pixel on screen. `outlined` keeps it readable over the scene. */
export function PixelNumber({ value, pixel = 5, outlined = false, className = '' }) {
  const text = String(Math.max(0, Math.floor(value)));
  const pad = outlined ? 1 : 0;
  const w = text.length * (DIGIT_W + 1) - 1 + pad * 2;
  const h = DIGIT_H + pad * 2;
  const d = digitsPath(text);
  return (
    <svg
      role="img"
      aria-label={text}
      width={w * pixel}
      height={h * pixel}
      viewBox={`${-pad} ${-pad} ${w} ${h}`}
      shapeRendering="crispEdges"
      className={`block ${className}`}
    >
      {outlined && <path d={d} fill="var(--charcoal)" stroke="var(--charcoal)" strokeWidth="2" />}
      <path d={d} fill="currentColor" />
    </svg>
  );
}
