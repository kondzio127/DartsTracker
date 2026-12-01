import type { BoardNumber, DartLanding, DetailedDartInput } from '../types/scoring';

export const DARTBOARD_SEGMENT_ORDER = Object.freeze([
    20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5,
] as const satisfies readonly BoardNumber[]);

const fullTurn = 2 * Math.PI;
const sectorWidth = fullTurn / DARTBOARD_SEGMENT_ORDER.length;

/** Radians clockwise from 12 o'clock. Sector 20 straddles zero. */
export const DARTBOARD_SECTORS = Object.freeze(DARTBOARD_SEGMENT_ORDER.map((segment, index) => Object.freeze({
    segment,
    startAngle: (index - 0.5) * sectorWidth,
    endAngle: (index + 0.5) * sectorWidth,
})));

// WDF Playing and Tournament Rules, 20th revision, sections 4.01–4.02.
// https://site.dartswdf.com/wp-content/uploads/2020/05/2018-02-28_WDF_Playing_and_Tournament_Rules_rev20.pdf#page=6
// Use the nominal 451 mm face diameter, bull diameters, outer scoring radii,
// and 8 mm conventional ring widths. Model wires as zero-width boundaries.
const faceRadiusMm = 451 / 2;
const trebleOuterMm = 107.4;
const doubleOuterMm = 170;
const ringWidthMm = 8;

/**
 * Ordered from the centre outwards, in units of the full board face radius.
 * Each band starts at the preceding band's outer radius (or at zero for the bullseye).
 */
export const DARTBOARD_BANDS = Object.freeze(([
    { kind: 'bullseye', outerRadius: (12.7 / 2) / faceRadiusMm, multiplier: 2 },
    { kind: 'outer-bull', outerRadius: (31.8 / 2) / faceRadiusMm, multiplier: 1 },
    { kind: 'inner-single', outerRadius: (trebleOuterMm - ringWidthMm) / faceRadiusMm, multiplier: 1 },
    { kind: 'treble', outerRadius: trebleOuterMm / faceRadiusMm, multiplier: 3 },
    { kind: 'outer-single', outerRadius: (doubleOuterMm - ringWidthMm) / faceRadiusMm, multiplier: 1 },
    { kind: 'double', outerRadius: doubleOuterMm / faceRadiusMm, multiplier: 2 },
    { kind: 'miss', outerRadius: 1 },
] as const).map(band => Object.freeze(band)));

type ScoringBand = Exclude<typeof DARTBOARD_BANDS[number]['kind'], 'miss'>;
type ScoringLanding = Exclude<DartLanding, { kind: 'miss' }>;

export type DartboardHit =
    | { kind: 'hit'; region: ScoringBand; landing: ScoringLanding }
    | { kind: 'miss' }
    | { kind: 'outside-board' }
    | { kind: 'invalid' };

// Allow for rounding when a point on a boundary is generated with sin/cos or
// scaled from a rendered board. Used in normalized radii and sector widths.
const boundaryTolerance = 32 * Number.EPSILON;

/**
 * Hit-test a screen selection with the bull at (0, 0), +x to the right and
 * +y down. A radius of 1 is the physical face edge. Ring boundaries belong
 * to the inner band. Sector boundaries belong to the clockwise sector.
 */
export function hitTestDartboard(x: number, y: number): DartboardHit {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { kind: 'invalid' };

    const radius = Math.hypot(x, y);
    const band = DARTBOARD_BANDS.find(({ outerRadius }) => radius <= outerRadius + boundaryTolerance);
    if (!band) return { kind: 'outside-board' };
    if (band.kind === 'miss') return { kind: 'miss' };
    if (band.kind === 'bullseye' || band.kind === 'outer-bull') {
        return { kind: 'hit', region: band.kind, landing: { kind: 'bull', multiplier: band.multiplier } };
    }

    const angle = Math.atan2(x, -y);
    const sectorPosition = (angle - DARTBOARD_SECTORS[0].startAngle) / sectorWidth;
    const sectorIndex = Math.floor(sectorPosition + boundaryTolerance);
    const count = DARTBOARD_SECTORS.length;
    const { segment } = DARTBOARD_SECTORS[(sectorIndex + count) % count];
    return { kind: 'hit', region: band.kind, landing: { kind: 'number', segment, multiplier: band.multiplier } };
}

/** Hit-test in layout units using the centre and full face radius of a circular board. */
export function hitTestDartboardPoint(
    x: number, y: number, centerX: number, centerY: number, faceRadius: number,
): DartboardHit {
    if (![x, y, centerX, centerY, faceRadius].every(Number.isFinite) || faceRadius <= 0) {
        return { kind: 'invalid' };
    }

    const normalizedX = (x - centerX) / faceRadius;
    const normalizedY = (y - centerY) / faceRadius;
    // Overflow from finite inputs implies a point beyond the face radius.
    if (!Number.isFinite(normalizedX) || !Number.isFinite(normalizedY)) return { kind: 'outside-board' };
    return hitTestDartboard(normalizedX, normalizedY);
}

/** Convert a scoring hit to an observation with no inferred intended target. */
export function toDartboardInput(hit: DartboardHit): DetailedDartInput | null {
    return hit.kind === 'hit' ? { kind: 'dart', source: 'dartboard', landing: hit.landing } : null;
}

/** Explicitly record a zero independently of any coordinate lookup. */
export function createDartboardMissInput(): DetailedDartInput {
    return { kind: 'dart', source: 'dartboard', landing: { kind: 'miss' } };
}
