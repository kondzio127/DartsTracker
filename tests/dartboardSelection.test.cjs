const test = require('node:test');
const assert = require('node:assert/strict');
const {
  assistedSelectionAt, normalizeDartboardPoint, scoringDartAt, singleDartSubmission, updatePrecisionGesture,
} = require('../build/engine-tests/src/engine/dartboardSelection.js');
const { DARTBOARD_SEGMENT_ORDER, hitTestDartboard } = require('../build/engine-tests/src/engine/dartboardGeometry.js');
const { validateDetailedDartInput, getLandingScore } = require('../build/engine-tests/src/engine/scoringValidation.js');

const bull = { x: 0, y: 0 };
const outerBull = { x: 0, y: -0.05 };
const treble20 = { x: 0, y: -103 / 225.5 };
const rim = { x: 0, y: -0.9 };
const outside = { x: 1.1, y: 0 };
const invalid = { x: NaN, y: 0 };

function checkDart(dart, landing, score) {
  assert.deepEqual(dart.input, { kind: 'dart', source: 'dartboard', landing });
  const validated = validateDetailedDartInput(dart.input);
  assert.equal(validated.valid, true);
  assert.deepEqual(validated.value.intendedTarget, { kind: 'unknown' });
  assert.equal(getLandingScore(dart.input.landing), score);
  if (dart.selection) {
    assert.deepEqual(hitTestDartboard(dart.selection.x, dart.selection.y),
      { kind: 'hit', region: dart.selection.region, landing });
  }
}

test('direct selection converts the board centre and ignores every non-scoring point', () => {
  for (const width of [296, 351, 369, 406]) {
    const point = normalizeDartboardPoint(width / 2, width / 2, width);
    assert.deepEqual(point, bull);
    checkDart(scoringDartAt(point), { kind: 'bull', multiplier: 2 }, 50);
  }
  assert.equal(scoringDartAt(rim), null);
  assert.equal(scoringDartAt(outside), null);
  assert.equal(scoringDartAt(invalid), null);
});

test('assisted mode offers three valid landing choices for every numbered sector', () => {
  for (const [index, segment] of DARTBOARD_SEGMENT_ORDER.entries()) {
    const angle = index * Math.PI / 10;
    const choice = assistedSelectionAt({ x: 0.3 * Math.sin(angle), y: -0.3 * Math.cos(angle) });
    assert.equal(choice.title, `Choose a multiplier for ${segment}`);
    assert.deepEqual(choice.options.map(option => option.label), ['Single', 'Double', 'Treble']);
    for (const [index, { dart }] of choice.options.entries()) {
      const multiplier = index + 1;
      checkDart(dart, { kind: 'number', segment, multiplier }, segment * multiplier);
      assert.equal('selection' in dart, false);
    }
  }
});

test('either bull region offers 25 and 50 while non-scoring points offer no choices', () => {
  for (const point of [bull, outerBull]) {
    const choice = assistedSelectionAt(point);
    assert.deepEqual(choice.options.map(option => option.label), ['25', '50']);
    for (const [index, { dart }] of choice.options.entries()) {
      checkDart(dart, { kind: 'bull', multiplier: index + 1 }, (index + 1) * 25);
      assert.equal('selection' in dart, false);
    }
  }
  for (const point of [rim, outside, invalid]) assert.equal(assistedSelectionAt(point), null);
});

test('a submission consumes itself before forwarding, even when reentered or invoked again', () => {
  const dart = scoringDartAt(bull);
  const calls = [];
  const submit = singleDartSubmission(value => {
    calls.push(value);
    submit(value);
  });
  submit(dart);
  submit(dart);
  assert.deepEqual(calls, [dart]);
});

test('precision tracks one pointer and consumes its release exactly once', () => {
  const initial = updatePrecisionGesture(null, { kind: 'start', pointerId: 1, point: rim });
  assert.deepEqual(initial, { gesture: { pointerId: 1, point: rim }, dart: null });
  for (const kind of ['start', 'move', 'release', 'cancel']) {
    const event = { kind, pointerId: 2, point: bull };
    assert.deepEqual(updatePrecisionGesture(initial.gesture, event), initial);
  }
  const move = updatePrecisionGesture(initial.gesture, { kind: 'move', pointerId: 1, point: bull });
  assert.deepEqual(move, { gesture: { pointerId: 1, point: bull }, dart: null });
  const release = { kind: 'release', pointerId: 1, point: treble20 };
  const done = updatePrecisionGesture(move.gesture, release);
  assert.equal(done.gesture, null);
  checkDart(done.dart, { kind: 'number', segment: 20, multiplier: 3 }, 60);
  assert.deepEqual(updatePrecisionGesture(done.gesture, release), { gesture: null, dart: null });
});

test('precision cancels invalid starts, non-scoring releases and interrupted gestures', () => {
  const idle = { gesture: null, dart: null };
  for (const point of [outside, invalid]) {
    assert.deepEqual(updatePrecisionGesture(null, { kind: 'start', pointerId: 1, point }), idle);
  }
  const { gesture } = updatePrecisionGesture(null, { kind: 'start', pointerId: 1, point: bull });
  assert.deepEqual(updatePrecisionGesture(gesture, { kind: 'move', pointerId: 1, point: invalid }), idle);
  for (const point of [rim, outside, invalid]) {
    assert.deepEqual(updatePrecisionGesture(gesture, { kind: 'release', pointerId: 1, point }), idle);
  }
  for (const cancel of [{ kind: 'cancel' }, { kind: 'cancel', pointerId: 1 }]) {
    const result = updatePrecisionGesture(gesture, cancel);
    assert.deepEqual(result, idle);
    assert.deepEqual(updatePrecisionGesture(result.gesture, { kind: 'release', pointerId: 1, point: bull }), idle);
  }
});
