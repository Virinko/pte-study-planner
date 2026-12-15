type Placement = { column: number; width: number; row: number; span: number };

// A zero denotes a short card. Positive spans come from the long cards' intrinsic heights.
export function reportPuzzle(spans: number[]) {
  const positions: Placement[] = [];
  const short: number[] = [];
  const long: number[] = [];
  spans.forEach((span, index) => (span ? long : short).push(index));
  const columns = long.length ? 4 : Math.max(1, Math.min(4, short.length));
  const heights = [0, 0];
  const last: Placement[][] = [[], []];

  // Each half-row holds a long card, two short cards or one widened short card.
  function place(side: number, indices: number[], span: number) {
    const width = 2 / indices.length;
    last[side] = indices.map((index, offset) => {
      const column = 1 + side * 2 + offset * width;
      const placement = { column, width, row: heights[side] + 1, span };
      positions[index] = placement;
      return placement;
    });
    heights[side] += span;
  }

  if (spans.length === 1 || (!long.length && short.length <= 4)) {
    spans.forEach((span, index) => {
      positions[index] = { column: index + 1, width: span ? 4 : 1, row: 1, span: span || 1 };
    });
    return { columns, positions };
  }

  long.sort((a, b) => spans[b] - spans[a]);
  for (const index of long) {
    place(heights[1] <= heights[0] ? 1 : 0, [index], spans[index]);
  }

  // Finish the shorter side first. Split the final pair when both halves need a card.
  while (short.length) {
    const equal = heights[0] === heights[1];
    // With five short cards left, use a 3 + 2 finish instead of a full-width orphan.
    if (equal && short.length === 5) {
      place(0, short.splice(0, 2), 1);
      place(1, short.splice(0, 1), 1);
      continue;
    }
    const take = equal && short.length === 2 ? 1 : 2;
    if (equal && short.length === 1) {
      positions[short[0]] = { column: 1, width: 4, row: heights[0] + 1, span: 1 };
      break;
    }
    place(heights[0] <= heights[1] ? 0 : 1, short.splice(0, take), 1);
  }
  const difference = heights[0] - heights[1];
  for (const card of last[difference > 0 ? 1 : 0]) card.span += Math.abs(difference);
  return { columns, positions };
}
