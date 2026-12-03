const test = require('node:test');
const assert = require('node:assert/strict');
const { fitBoardDiameter, magnifierCorner } = require('../build/engine-tests/src/components/dartboardLayout.js');

test('board fits available width or height with scrolling below the minimum useful diameter', () => {
  assert.equal(fitBoardDiameter(359, 326.9), 326);
  assert.equal(fitBoardDiameter(377, 518), 377);
  assert.equal(fitBoardDiameter(304, 227), 260);
  assert.equal(fitBoardDiameter(235, 100), 235);
  assert.equal(fitBoardDiameter(900, 800), 520);
});

test('the initial point places the magnifier in the opposite corner', () => {
  assert.deepEqual(magnifierCorner({ x: -0.3, y: -0.4 }), { horizontal: 'right', vertical: 'bottom' });
  assert.deepEqual(magnifierCorner({ x: 0.3, y: -0.4 }), { horizontal: 'left', vertical: 'bottom' });
  assert.deepEqual(magnifierCorner({ x: -0.3, y: 0.4 }), { horizontal: 'right', vertical: 'top' });
  assert.deepEqual(magnifierCorner({ x: 0.3, y: 0.4 }), { horizontal: 'left', vertical: 'top' });
});
