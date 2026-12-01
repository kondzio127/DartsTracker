const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DARTBOARD_SEGMENT_ORDER, DARTBOARD_SECTORS, DARTBOARD_BANDS,
  hitTestDartboard, hitTestDartboardPoint, toDartboardInput, createDartboardMissInput,
} = require('../build/engine-tests/src/engine/dartboardGeometry.js');
const {
  validateDartLanding, validateDetailedDartInput, getLandingScore,
} = require('../build/engine-tests/src/engine/scoringValidation.js');

const segments = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const faceRadiusMm = 225.5;
const offset = 1e-9;

function pointAt(radius, degrees) {
  const angle = degrees * Math.PI / 180;
  return [radius * Math.sin(angle), -radius * Math.cos(angle)];
}

function numberHit(region, segment, multiplier) {
  return { kind: 'hit', region, landing: { kind: 'number', segment, multiplier } };
}

function assertScoringContract(hit, score) {
  assert.deepEqual(validateDartLanding(hit.landing), { valid: true, value: hit.landing });
  const input = toDartboardInput(hit);
  assert.deepEqual(input, { kind: 'dart', source: 'dartboard', landing: hit.landing });
  assert.deepEqual(validateDetailedDartInput(input), {
    valid: true, value: { ...input, intendedTarget: { kind: 'unknown' } },
  });
  assert.equal(getLandingScore(input.landing), score);
}

test('all 20 clockwise sectors contain four scoring regions compatible with scoring validators', () => {
  assert.deepEqual(DARTBOARD_SEGMENT_ORDER, segments);
  const regions = [
    ['inner-single', 50, 1],
    ['treble', 103, 3],
    ['outer-single', 130, 1],
    ['double', 166, 2],
  ];
  for (const [index, segment] of segments.entries()) {
    for (const [region, radiusMm, multiplier] of regions) {
      const hit = hitTestDartboard(...pointAt(radiusMm / faceRadiusMm, index * 18));
      assert.deepEqual(hit, numberHit(region, segment, multiplier));
      assertScoringContract(hit, segment * multiplier);
    }
  }
});

test('the bulls are circular and validate as 50 and 25', () => {
  const bullseye = { kind: 'hit', region: 'bullseye', landing: { kind: 'bull', multiplier: 2 } };
  const outerBull = { kind: 'hit', region: 'outer-bull', landing: { kind: 'bull', multiplier: 1 } };
  assert.deepEqual(hitTestDartboard(0, 0), bullseye);
  for (const degrees of [0, 90, 180, 270]) {
    assert.deepEqual(hitTestDartboard(...pointAt(5 / faceRadiusMm, degrees)), bullseye);
    assert.deepEqual(hitTestDartboard(...pointAt(10 / faceRadiusMm, degrees)), outerBull);
  }
  assertScoringContract(bullseye, 50);
  assertScoringContract(outerBull, 25);
});

test('all ring boundaries belong to the inner band, including the outer board edge', () => {
  const boundaries = [
    [6.35, 'bullseye', 'outer-bull'],
    [15.9, 'outer-bull', 'inner-single'],
    [99.4, 'inner-single', 'treble'],
    [107.4, 'treble', 'outer-single'],
    [162, 'outer-single', 'double'],
    [170, 'double', 'miss'],
    [225.5, 'miss', 'outside-board'],
  ];
  const regionAt = (radius, degrees) => {
    const hit = hitTestDartboard(...pointAt(radius, degrees));
    return hit.region ?? hit.kind;
  };
  for (const [index, [radiusMm, inside, outside]] of boundaries.entries()) {
    const radius = radiusMm / faceRadiusMm;
    assert.equal(DARTBOARD_BANDS[index].kind, inside);
    assert.ok(Math.abs(DARTBOARD_BANDS[index].outerRadius - radius) < Number.EPSILON);
    for (const degrees of [0, 43, 180, 293]) {
      assert.equal(regionAt(radius - offset, degrees), inside);
      assert.equal(regionAt(radius, degrees), inside);
      assert.equal(regionAt(radius + offset, degrees), outside);
    }
  }
});

test('all sector boundaries belong to the clockwise sector, including the wrap back to 20', () => {
  for (const [index, segment] of segments.entries()) {
    const boundaryDegrees = index * 18 + 9;
    const clockwise = segments[(index + 1) % segments.length];
    const { startAngle, endAngle } = DARTBOARD_SECTORS[index];
    assert.equal(DARTBOARD_SECTORS[index].segment, segment);
    assert.ok(Math.abs(startAngle - (boundaryDegrees - 18) * Math.PI / 180) < 1e-14);
    assert.ok(Math.abs(endAngle - boundaryDegrees * Math.PI / 180) < 1e-14);
    assert.deepEqual(hitTestDartboard(...pointAt(0.3, boundaryDegrees - offset)),
      numberHit('inner-single', segment, 1));
    assert.deepEqual(hitTestDartboard(...pointAt(0.3, boundaryDegrees)),
      numberHit('inner-single', clockwise, 1));
    assert.deepEqual(hitTestDartboard(...pointAt(0.3, boundaryDegrees + offset)),
      numberHit('inner-single', clockwise, 1));

    // A point generated from the shared drawing angles and radii obeys both ties.
    const radius = DARTBOARD_BANDS.find(band => band.kind === 'treble').outerRadius;
    assert.deepEqual(hitTestDartboard(radius * Math.sin(endAngle), -radius * Math.cos(endAngle)),
      numberHit('treble', clockwise, 3));
  }
});

test('12 o’clock is 20 and positive screen axes rotate clockwise through 6, 3 and 11', () => {
  assert.deepEqual(hitTestDartboard(0, -0.3), numberHit('inner-single', 20, 1));
  assert.deepEqual(hitTestDartboard(0.3, 0), numberHit('inner-single', 6, 1));
  assert.deepEqual(hitTestDartboard(0, 0.3), numberHit('inner-single', 3, 1));
  assert.deepEqual(hitTestDartboard(-0.3, 0), numberHit('inner-single', 11, 1));
});

test('layout coordinates agree with normalized hits across board sizes and centres', () => {
  const points = [
    [0, 0], ...[0.05, 0.3, 107.4 / faceRadiusMm, 0.6, 0.74, 0.9, 1, 1.1].flatMap(
      radius => [0, 9, 90, 180, 351].map(degrees => pointAt(radius, degrees)),
    ),
  ];
  for (const [centerX, centerY, faceRadius] of [[24, 24, 24], [189, 327, 152.5], [-700, 410, 500]]) {
    for (const [x, y] of points) {
      assert.deepEqual(
        hitTestDartboardPoint(centerX + x * faceRadius, centerY + y * faceRadius, centerX, centerY, faceRadius),
        hitTestDartboard(x, y),
      );
    }
  }
});

test('on-face misses, off-board touches and invalid coordinates produce no draft dart', () => {
  const cases = [
    [hitTestDartboard(0, -0.9), 'miss'],
    [hitTestDartboard(0.8, 0.8), 'outside-board'],
    [hitTestDartboard(Number.MAX_VALUE, Number.MAX_VALUE), 'outside-board'],
    [hitTestDartboardPoint(Number.MAX_VALUE, 0, -Number.MAX_VALUE, 0, 1), 'outside-board'],
    [hitTestDartboard(NaN, 0), 'invalid'],
  ];
  for (const [hit, kind] of cases) {
    assert.deepEqual(hit, { kind });
    assert.equal(toDartboardInput(hit), null);
  }

  const miss = createDartboardMissInput();
  assert.deepEqual(miss, { kind: 'dart', source: 'dartboard', landing: { kind: 'miss' } });
  assert.deepEqual(validateDartLanding(miss.landing), { valid: true, value: miss.landing });
  assert.deepEqual(validateDetailedDartInput(miss), {
    valid: true, value: { ...miss, intendedTarget: { kind: 'unknown' } },
  });
  assert.equal(getLandingScore(miss.landing), 0);
});

test('non-numeric, non-finite and missing inputs are invalid, including invalid layouts', () => {
  for (const value of [NaN, Infinity, -Infinity, undefined, null, '0', {}]) {
    assert.deepEqual(hitTestDartboard(value, 0), { kind: 'invalid' });
    assert.deepEqual(hitTestDartboard(0, value), { kind: 'invalid' });
    for (let index = 0; index < 5; index++) {
      const args = [0, 0, 0, 0, 1];
      args[index] = value;
      assert.deepEqual(hitTestDartboardPoint(...args), { kind: 'invalid' });
    }
  }
  for (const radius of [0, -0, -1]) {
    assert.deepEqual(hitTestDartboardPoint(0, 0, 0, 0, radius), { kind: 'invalid' });
  }
});
