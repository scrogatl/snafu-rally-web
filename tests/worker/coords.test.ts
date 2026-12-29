// SPDX-License-Identifier: GPL-3.0-or-later
// Coordinate parser (worker/coords.ts). The same examples check the page copy in tests/files.test.mjs.
import { describe, expect, it } from 'vitest';
import { parseCoord, type Axis } from '../../worker/coords';
import data from '../shared/coords-cases.json';

describe('parseCoord', () => {
  for (const [axis, input, want] of data.cases as Array<[Axis, string, number | null | 'bad']>) {
    it(`${axis} ${JSON.stringify(input)} -> ${want}`, () => {
      const got = parseCoord(input, axis);
      if (want === 'bad') expect(got).toBeNaN();
      else expect(got).toBe(want);
    });
  }

  it('takes JSON numbers as they are and refuses other types', () => {
    expect(parseCoord(44.25, 'lat')).toBe(44.25);
    expect(parseCoord(null, 'lat')).toBeNull();
    expect(parseCoord(undefined, 'lon')).toBeNull();
    expect(parseCoord(Infinity, 'lat')).toBeNaN();
    expect(parseCoord(true, 'lat')).toBeNaN();
  });
});
