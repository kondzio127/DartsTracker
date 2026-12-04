const test = require('node:test');
const assert = require('node:assert/strict');
const { getCheckoutAdvice, isCheckoutReachable } = require('../build/engine-tests/src/engine/x01.js');
const { getX01Recommendation, recommendationTargetLabel } = require('../build/engine-tests/src/engine/x01Recommendations.js');

const snapshots = [
  [40, 1, ['D20']], [50, 1, ['BULL']], [25, 2, ['5', 'D10']],
  [60, 2, ['D10', 'D20']], [82, 2, ['T14', 'D20']], [110, 2, ['T20', 'BULL']],
  [110, 3, ['T20', 'BULL']], [141, 3, ['T20', 'T15', 'D18']],
  [167, 3, ['T20', 'T19', 'BULL']], [170, 3, ['T20', 'T20', 'BULL']],
];
const setups = [
  [60, 1, 'D10', 40, ['D20']], [120, 2, 'T20', 60, ['D10', 'D20']],
  [170, 2, 'T20', 110, ['T20', 'BULL']], [169, 3, 'T20', 109, ['T20', 'T3', 'D20']],
  [171, 3, 'T20', 111, ['T20', '11', 'D20']], [230, 3, 'T20', 170, ['T20', 'T20', 'BULL']],
];

test('legacy checkout and setup recommendations keep their original ranking and presentation', () => {
  for (const [score, budget, route] of snapshots) {
    assert.deepEqual(getCheckoutAdvice(score, budget), {
      kind: 'checkout', dartsNeeded: route.length, route, message: `Checkout in ${route.length}: ${route.join(' → ')}`,
    });
    const typed = getX01Recommendation(score, budget);
    assert.deepEqual([typed.nextTarget, ...typed.remainingRoute].map(recommendationTargetLabel), route);
  }
  for (const [score, budget, aim, leaves, nextOut] of setups) {
    assert.deepEqual(getCheckoutAdvice(score, budget), { kind: 'no-checkout',
      message: `No checkout with ${budget} dart${budget === 1 ? '' : 's'} left.`, setup: { aim, leaves, nextOut } });
    const typed = getX01Recommendation(score, budget);
    assert.equal(typed.kind, 'setup');
    assert.equal(recommendationTargetLabel(typed.nextTarget), aim);
    assert.equal(typed.remainingAfterNext, leaves);
    assert.deepEqual(typed.nextVisitRoute.map(recommendationTargetLabel), nextOut);
  }
  // Two equal-ranked second darts score 24. Stable board ordering keeps treble eight ahead of double twelve.
  assert.deepEqual(getCheckoutAdvice(124, 3).route, ['T20', 'T8', 'D20']);
});

const scoreOf = target => (target.kind === 'bull' ? 25 : target.segment) * target.multiplier;
function verifyRoute(remaining, budget, route) {
  assert.ok(route.length >= 1 && route.length <= budget);
  for (const [index, dart] of route.entries()) {
    assert.ok([1, 2, 3].includes(dart.multiplier));
    if (dart.kind === 'bull') assert.ok(dart.multiplier <= 2);
    else assert.ok(Number.isInteger(dart.segment) && dart.segment >= 1 && dart.segment <= 20);
    remaining -= scoreOf(dart);
    if (index === route.length - 1) {
      assert.equal(dart.multiplier, 2);
      assert.equal(remaining, 0);
    } else {
      assert.ok(remaining >= 2);
    }
  }
}

test('every recommendation through 230 honours the current budget and all prefixes of the route', () => {
  for (let remaining = 2; remaining <= 230; remaining++) {
    for (let budget = 1; budget <= 3; budget++) {
      const result = getX01Recommendation(remaining, budget);
      if (isCheckoutReachable(remaining, budget)) {
        assert.equal(result?.kind, 'checkout');
        verifyRoute(remaining, budget, [result.nextTarget, ...result.remainingRoute]);
      } else if (result) {
        assert.equal(result.kind, 'setup');
        assert.ok(result.remainingAfterNext >= 2);
        verifyRoute(result.remainingAfterNext, 3, result.nextVisitRoute);
      }
      if (result) assert.equal(result.remainingAfterNext, remaining - scoreOf(result.nextTarget));
    }
  }
});

test('invalid or terminal inputs and scores above the advice threshold return no target', () => {
  for (const [score, darts] of [[0, 3], [1, 3], [2, 0], [40, 1.5], [40, 4], [60.5, 3], [NaN, 2], [231, 3], [501, 3]]) {
    assert.equal(getX01Recommendation(score, darts), null);
  }
  assert.equal(getX01Recommendation(170, 3).kind, 'checkout');
  assert.equal(getX01Recommendation(170, 2).kind, 'setup');
});
