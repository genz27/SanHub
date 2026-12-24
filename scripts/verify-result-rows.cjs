// node --test scripts/verify-result-rows.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resultRowHeights } = require('../components/generator/result-rows');

const wide = 16 / 9;
function check(ratios, width, gap, target) {
  const heights = resultRowHeights(ratios, width, gap, target);
  assert.equal(heights.length, ratios.length);
  let filled = 0;
  for (let i = 0; i < heights.length; i++) {
    const height = heights[i];
    assert.ok(Number.isFinite(height) && height > 0);
    const size = ratios[i] * height;
    if (filled && filled + gap + size > width + 1e-6) {
      assert.ok(Math.abs(width - filled) < 1e-6, 'Unfilled inner row');
      filled = 0;
    }
    if (filled) assert.equal(height, heights[i - 1]);
    filled += (filled ? gap : 0) + size;
    assert.ok(filled <= width + 1e-6);
  }
  if (filled < width - 1e-6) assert.equal(heights.at(-1), target);
  return heights;
}

test('fits rows that would wrap early at the old 88% threshold', () => {
  const triple = check([wide, wide, wide], 640, 10, 136);
  assert.deepEqual(triple, Array(3).fill(116.25));
  const mixed = check([9 / 16, wide, wide, wide, 7 / 3, 1], 1248, 10, 170.64);
  assert.ok(mixed[0] > 170 && mixed[0] < 210);
  assert.equal(mixed[0], mixed[3]);
  assert.equal(mixed[4], 170.64);
  assert.equal(mixed[5], mixed[4]);
});

test('avoids an orphan when all five cards fit near the target size', () => {
  const row = check(Array(5).fill(wide), 1248, 10, 171);
  assert.equal(new Set(row).size, 1);
  assert.ok(row[0] >= 135);
});

test('keeps sparse results compact and waits for a visible container', () => {
  assert.deepEqual(resultRowHeights([], 320, 10, 96), []);
  assert.deepEqual(resultRowHeights([1], 0, 10, 96), []);
  assert.deepEqual(check([9 / 16], 1248, 10, 171), [171]);
  assert.deepEqual(check([1, 1], 1248, 10, 171), [171, 171]);
});

test('ordered mixed media including very wide frames and task cards fill every non-final row', () => {
  const kinds = [wide, wide, 1, 9 / 16, 4, 1, 4 / 3, 1.3, 2.35, 1 / 3, 1];
  for (const gap of [8, 10, 12.5]) {
    for (let width = 253.25; width < 1281; width += 7.75) {
      for (const count of [4, 6, 11, 36, 236]) {
        const ratios = Array.from({ length: count }, (_, i) => kinds[i % kinds.length]);
        check(ratios, width, gap, width <= 596 ? Math.min(118, width * 0.295) : 171);
      }
    }
  }
});
