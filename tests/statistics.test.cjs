const test = require('node:test');
const assert = require('node:assert/strict');
const { isCheckoutReachable, createInitialLegState } = require('../build/engine-tests/src/engine/x01.js');
const { recordX01Dart, endX01Turn } = require('../build/engine-tests/src/application/x01Operations.js');
const { aggregatePlayerStats, getPlayerLegStats, getPlayerMatchStats, getRecordedScores } =
  require('../build/engine-tests/src/utils/stats.js');

const visit = (scores, fields = {}) => {
  const totalScore = (scores ?? []).reduce((total, score) => total + (score ?? 0), 0);
  return { playerId: 'a', scores, totalScore, remainingBefore: 501,
    remainingAfter: 501 - totalScore, isBust: false, isCheckout: false, ...fields };
};
const checkout = (scores, fields = {}) => visit(scores, {
  isCheckout: true, remainingAfter: 0, remainingBefore: scores?.reduce((a, b) => a + b, 0), ...fields,
});
const leg = (id, visits, winnerPlayerId = 'a') => ({ id, startingPlayerId: 'a', winnerPlayerId, visits });
const match = (id, legs, startScore = 501) => ({
  id, status: 'COMPLETED', mode: 'X01', playerIds: ['a', 'b'], startScore, legs,
});
const stats = (...legs) => aggregatePlayerStats([match('match', legs)], [], 'a');

test('checkout reachability agrees with independently enumerated board scores for every start and dart budget', () => {
  const setups = [25, 50];
  const finishes = [50];
  for (let ring = 1; ring <= 3; ring++) {
    for (let segment = 1; segment <= 20; segment++) setups.push(ring * segment);
  }
  for (let even = 2; even <= 40; even += 2) finishes.push(even);
  let reachable = new Set(finishes);
  for (let budget = 1; budget <= 3; budget++) {
    for (let start = 1; start <= 170; start++) {
      assert.equal(isCheckoutReachable(start, budget), reachable.has(start), `${start} with ${budget} darts`);
    }
    const previous = reachable;
    reachable = new Set([...previous, ...setups.flatMap(hit => [...previous].map(finish => hit + finish))]);
  }
  for (const invalid of [undefined, 0, 1.5, 171, Infinity, NaN]) assert.equal(isCheckoutReachable(invalid), false);
});

test('checkout conversion pairs successes and eligible visits while preserving independent known outcomes', () => {
  const unfinishable = [159, 162, 163, 165, 166, 168, 169, 171].map(start =>
    visit([0], { remainingBefore: start, remainingAfter: start }));
  const data = leg('one', [
    ...unfinishable,
    visit([60], { remainingBefore: 170, remainingAfter: 110 }),
    visit([0], { remainingBefore: 39, remainingAfter: 39 }),
    visit([60], { isBust: true, totalScore: 0, remainingAfter: 50, remainingBefore: 50 }),
    checkout([40], { remainingBefore: undefined, segments: [20], multipliers: [2] }),
    checkout([50], { segments: [25], multipliers: [2] }),
    checkout(undefined, { totalScore: undefined, remainingBefore: undefined }),
    checkout([40], { remainingBefore: 41 }),
    checkout([20], { segments: [20], multipliers: [1] }),
    checkout([40], { isBust: true }),
    visit([10], { remainingBefore: 60, remainingAfter: 40, totalScore: 20 }),
  ]);
  const result = getPlayerLegStats(data, 'a');
  assert.deepEqual(result.checkouts.overall, { successes: 2, opportunities: 5, pct: 40 });
  assert.deepEqual(result.checkouts.from40to80, { successes: 2, opportunities: 3, pct: 200 / 3 });
  assert.deepEqual(result.checkouts.from81to120, { successes: 0, opportunities: 0, pct: null });
  assert.deepEqual(result.checkouts.from121to170, { successes: 0, opportunities: 1, pct: 0 });
  assert.deepEqual(result.checkouts.coverage, { quality: 'partial', usable: 13, excluded: 5 });
  assert.equal(result.outcomes.checkouts, 4);
  assert.equal(getPlayerLegStats(leg('none', unfinishable), 'a').checkouts.overall.pct, null);
  assert.equal(getPlayerLegStats(leg('win', [checkout([50])]), 'a').checkouts.overall.pct, 100);
  const impossible = getPlayerLegStats(leg('impossible', [checkout([45]), checkout([50], { totalScore: -1 })]), 'a');
  assert.equal(impossible.outcomes.checkouts, 0);
  assert.equal(impossible.checkouts.coverage.quality, 'unavailable');
  assert.deepEqual(result, getPlayerMatchStats(match('same', [data]), 'a'));
});

test('only trustworthy stored double and inner bull landings count, including landings in a bust', () => {
  const result = stats(leg('one', [
    visit([40, 60], { isBust: true, totalScore: 0, remainingBefore: 50, remainingAfter: 50,
      segments: [20, 20], multipliers: [2, 3] }),
    checkout([50], { segments: [25], multipliers: [2] }),
    visit([25, 0], { segments: [25, 0], multipliers: [1, 1] }),
    visit([36], { segments: [12, 18], multipliers: [3, 2] }),
    visit([36]),
    visit([40, 50, 30], { segments: [18, 25, 15], multipliers: [2, 3, 2] }),
    visit([0, 18], { segments: [0, 99], multipliers: [2, 2] }),
  ])).doubles;
  assert.deepEqual(result.bySegment, [{ segment: 15, count: 1 }, { segment: 20, count: 1 }]);
  assert.equal(result.innerBull, 1);
  assert.equal(result.incompleteVisits, 1);
  assert.deepEqual(result.coverage, { quality: 'partial', usable: 4, excluded: 3 });
  const observedZero = stats(leg('zero', [visit([0], { segments: [0], multipliers: [1] })])).doubles;
  assert.equal(observedZero.innerBull, 0);
  assert.deepEqual(observedZero.bySegment, []);
  assert.equal(observedZero.coverage.quality, 'complete');
  const noLanding = stats(leg('unknown', [visit([50])])).doubles;
  assert.equal(noLanding.innerBull, null);
  assert.equal(noLanding.coverage.quality, 'unavailable');
});

test('short visits, misses, malformed score arrays and independently recorded totals produce explicit coverage', () => {
  for (const invalid of [null, [], [0, 0, 0, 0], [17.1], [-1], [23], [59], [75], ['20'], [NaN], Array(2)]) {
    assert.equal(getRecordedScores(invalid), null);
  }
  assert.deepEqual(getRecordedScores([0, 25, 50]), [0, 25, 50]);
  const result = stats(leg('mixed', [
    visit([20, 20]),
    visit([20, 20, 0]),
    visit([0]),
    visit(undefined, { totalScore: 140, remainingAfter: 361 }),
    visit([20], { totalScore: 40, remainingAfter: 461 }),
  ]));
  assert.equal(result.average.value, 40);
  assert.equal(result.average.darts, 6);
  assert.deepEqual(result.average.coverage, { quality: 'partial', usable: 3, excluded: 2 });
  assert.deepEqual(result.recordedDarts, { count: 7, coverage: { quality: 'partial', usable: 4, excluded: 1 } });
  assert.equal(result.scoringVisits.count140Plus, 1);
  assert.equal(stats(leg('zero', [visit([0, 0])])).average.value, 0);
  assert.equal(stats(leg('unknown', [visit(undefined)])).recordedDarts.count, null);
  assert.equal(stats().average.value, null);
});

test('first nine weights individual darts, credits only the prefix, and ignores unknowns beyond the cutoff', () => {
  const eight = [visit([20, 20]), visit([20, 0, 20]), visit([20, 20, 20])];
  const split = leg('split', [...eight, visit([20, 60]), visit(undefined)]);
  const short = leg('short', [checkout([50])]);
  const result = stats(split, short, leg('unreliable', [visit(undefined), visit([60])]));
  assert.deepEqual(result.first9, { value: 63, darts: 10, coverage: { quality: 'partial', usable: 2, excluded: 1 } });
  const legacySplit = leg('legacy', [...eight, visit([20, null], { totalScore: 60, remainingAfter: 441 })]);
  assert.equal(stats(legacySplit).first9.value, 160 / 3);
  assert.equal(stats(legacySplit).first9.coverage.quality, 'complete');
  assert.equal(stats(leg('invalid-prefix', [...eight, visit([null, 20])])).first9.value, null);
});

test('a split bust credits zero even if the busting dart falls after the ninth dart', () => {
  const eight = [visit([20, 20]), visit([20, 0, 20]), visit([20, 20, 20])];
  const busted = visit([20, 60], { remainingBefore: 40, remainingAfter: 40, totalScore: 0, isBust: true });
  const result = stats(leg('bust', [...eight, busted]));
  assert.equal(result.first9.darts, 9);
  assert.equal(result.first9.value, 140 / 3);
  const unknownTail = { ...busted, scores: [20, null] };
  assert.equal(stats(leg('legacy-bust', [...eight, unknownTail])).first9.value, 140 / 3);
});

test('fastest recorded win requires complete counts and uses average then stable IDs for ties', () => {
  const a = match('a', [leg('winning', [checkout([20, 40])]), leg('shorter-loss', [visit([20])], 'b')], 60);
  const b = match('b', [leg('higher-average', [checkout([50, 40])])], 90);
  const c = match('c', [leg('tie', [checkout([50, 40])]), leg('unknown', [checkout(undefined, {totalScore: 90})])], 90);
  const result = aggregatePlayerStats([c, a, b], [], 'a');
  assert.deepEqual(result.bestLeg, { legId: 'higher-average', matchId: 'b', startScore: 90, dartsThrown: 2, avg3Dart: 135 });
  assert.deepEqual(result.bestLegCoverage, { quality: 'partial', usable: 3, excluded: 1 });
  assert.equal(stats(leg('loss', [visit([20])], 'b')).bestLeg, undefined);
});

test('equivalent Automatic and Manual scoring histories have identical archived statistics', () => {
  function finish(policy) {
    const active = { ...match('match', [], 60), playerIds: ['a'], bestOfLegs: 1, status: 'IN_PROGRESS', visitCompletionPolicy: policy };
    let state = { matches: [active], currentMatch: active, currentLegId: 'leg',
      currentLegState: createInitialLegState(['a'], 60), currentLegWins: { a: 0 } };
    const metadata = { visitId: 'visit', nextLegId: 'next', now: '2026-12-03T09:00:00Z' };
    for (const [source, multiplier] of [['keypad', 1], ['dartboard', 2]]) {
      state = recordX01Dart(state, 'leg', { kind: 'dart', source, landing: { kind: 'number', segment: 20, multiplier } }, metadata).state;
    }
    if (policy === 'manual') state = endX01Turn(state, 'leg', metadata).state;
    const completed = state.matches[0];
    assert.equal(completed.status, 'COMPLETED');
    const result = getPlayerMatchStats(completed, 'a');
    assert.equal(result.average.value, 90);
    assert.deepEqual(result, getPlayerLegStats(completed.legs[0], 'a'));
    return result;
  }
  assert.deepEqual(finish('manual'), finish('automatic'));
});
