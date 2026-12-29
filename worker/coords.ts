// SPDX-License-Identifier: GPL-3.0-or-later
// Reads a latitude or longitude the way people write them (SPEC 5.7). The page has the same rules
// in web/staff/coords.js (for the import preview); tests check both with the same examples.
//
// Accepted, with or without the degree sign and the minute (') and second (") marks:
//   31.99015   -81.0854             decimal degrees (minus = south or west)
//   N31 59.409   31 59.409N         degrees and decimal minutes (N31<degree sign> 59.409' too)
//   N31 59 24.5                      degrees, minutes and seconds
// A letter N or S (latitude) or E or W (longitude) may come first or last; S and W are negative.
// A letter and a minus sign together are refused. Minutes and seconds must be under 60, and only
// the last number may have decimals. The result is decimal degrees rounded to 6 places (about 10 cm).

export type Axis = 'lat' | 'lon';

// Degree, minute and second marks people paste from GPS units and map sites (as escapes: code is ASCII).
const MARKS = /[\u00b0\u00ba\u02da'\u2032\u2019\u00b4"\u2033\u201d]/g;

// null: blank. NaN: not a coordinate (or the wrong letter for this axis). Range is checked by the caller.
export function parseCoord(v: unknown, axis: Axis): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v !== 'string') return NaN;
  let t = v.trim().toUpperCase();
  if (t === '') return null;

  let sign = 1;
  let letter = '';
  const head = /^([NSEW])\s*/.exec(t);
  const tail = /\s*([NSEW])$/.exec(t);
  if (head && tail) return NaN;
  if (head) { letter = head[1]; t = t.slice(head[0].length); }
  else if (tail) { letter = tail[1]; t = t.slice(0, -tail[0].length); }
  if (letter) {
    const ok = axis === 'lat' ? 'NS' : 'EW';
    if (!ok.includes(letter)) return NaN;
    if (letter === 'S' || letter === 'W') sign = -1;
  }
  if (t.startsWith('-') || t.startsWith('+')) {
    if (letter) return NaN;
    if (t[0] === '-') sign = -1;
    t = t.slice(1);
  }

  const parts = t.replace(MARKS, ' ').trim().split(/\s+/);
  if (parts.length < 1 || parts.length > 3 || parts[0] === '') return NaN;
  if (!parts.every((p) => /^\d+(\.\d+)?$/.test(p))) return NaN;
  // Only the last number may have decimals ("31.5 20" is not a coordinate).
  if (parts.slice(0, -1).some((p) => p.includes('.'))) return NaN;
  const [deg, min = 0, sec = 0] = parts.map(Number);
  if (min >= 60 || sec >= 60) return NaN;
  const value = deg + min / 60 + sec / 3600;
  return sign * Math.round(value * 1e6) / 1e6;
}
