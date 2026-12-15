import assert from 'node:assert/strict';
import test from 'node:test';
import { reportPuzzle } from '../src/reportPuzzle.ts';

test('three short cards interlock with a two-row report card', () => {
  assert.deepEqual(reportPuzzle([0, 0, 0, 2]).positions, [
    { column: 1, width: 1, row: 1, span: 1 },
    { column: 2, width: 1, row: 1, span: 1 },
    { column: 1, width: 2, row: 2, span: 1 },
    { column: 3, width: 2, row: 1, span: 2 },
  ]);
});

test('report tiles fill a rectangle without overlap or clipped content', () => {
  for (let count = 0; count <= 16; count++) {
    for (const long of [[], [1], [2], [3], [2, 1], [2, 2], [4, 2, 1]]) {
      const input = [...Array(count).fill(0), ...long];
      if (!input.length) continue;
      const { columns, positions } = reportPuzzle(input);
      assert.equal(columns, long.length ? 4 : Math.min(4, count));
      assert.equal(positions.length, input.length);
      const cells = new Set();
      let height = 0;
      positions.forEach(({ column, width, row, span }, i) => {
        assert.ok(span >= Math.max(1, input[i]));
        assert.ok(column >= 1 && column + width - 1 <= columns);
        height = Math.max(height, row + span - 1);
        for (let x = column; x < column + width; x++) {
          for (let y = row; y < row + span; y++) {
            const id = x + ',' + y;
            assert.ok(!cells.has(id));
            cells.add(id);
          }
        }
      });
      assert.equal(cells.size, height * columns);
    }
  }
});
