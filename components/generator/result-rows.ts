// Choose contiguous rows together so a wide item near a line break can move to
// the next row without leaving a hole or an oversized final card.
export function resultRowHeights(ratios: number[], width: number, gap: number, target: number) {
  const count = ratios.length;
  if (!count || width <= 0 || target <= 0) return [];
  const cost = new Array<number>(count + 1).fill(Infinity);
  const next = new Array<number>(count);
  const heights = new Array<number>(count);
  cost[count] = 0;

  for (let start = count - 1; start >= 0; start--) {
    let sum = 0;
    for (let end = start; end < count; end++) {
      sum += ratios[end];
      const height = (width - (end - start) * gap) / sum;
      if (height <= 0) break;

      // Full rows always span the container. Only a sparse last row may stay
      // at the preferred height, especially for a single portrait.
      const scale = height / target;
      const sparse = end === count - 1 && scale > 1.3;
      // Prefer a modest increase over shrinking an extra card into the row.
      const deviation = (scale - 1) * (scale < 1 ? 1.8 : scale);
      const penalty = sparse ? (start === end ? 0.2 : 0.12) : deviation ** 2;
      const score = penalty + cost[end + 1];
      if (score < cost[start]) {
        cost[start] = score;
        next[start] = end + 1;
        heights[start] = sparse ? target : height;
      }
      // Longer rows only get shorter, and the remaining costs are nonnegative.
      if (scale <= 1 && penalty >= cost[start]) break;
    }
  }

  const result = new Array<number>(count);
  for (let i = 0; i < count; i = next[i]) result.fill(heights[i], i, next[i]);
  return result;
}
