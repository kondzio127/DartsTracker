import { DARTBOARD_BANDS, DARTBOARD_SECTORS, hitTestDartboard, toDartboardInput } from './dartboardGeometry';
import type { DartboardHit } from './dartboardGeometry';
import { validateDetailedDartInput } from './scoringValidation';
import type { BoardTarget, DetailedDartInput } from '../types/scoring';

export type DartboardInputMode = 'direct' | 'precision' | 'assisted';
export type DartboardPoint = { x: number; y: number };
type ScoringRegion = Extract<DartboardHit, { kind: 'hit' }>['region'];

/** Selection coordinates position a marker on screen. */
export type DartboardVisitDart =
    | { input: DetailedDartInput & { landing: BoardTarget }; selection: DartboardPoint & { region: ScoringRegion } }
    | { input: DetailedDartInput; selection: null };

export function normalizeDartboardPoint(x: number, y: number, width: number): DartboardPoint {
    const radius = width / 2;
    return { x: (x - radius) / radius, y: (y - radius) / radius };
}

export function scoringDartAt(point: DartboardPoint) {
    const hit = hitTestDartboard(point.x, point.y);
    const input = toDartboardInput(hit);
    if (hit.kind !== 'hit' || !input || !validateDetailedDartInput(input).valid) return null;
    return { input: { ...input, landing: hit.landing }, selection: { ...point, region: hit.region } };
}

type AssistedOption = { label: string; dart: NonNullable<ReturnType<typeof scoringDartAt>> };

function assistedOption(kind: ScoringRegion, angle: number, label: string): AssistedOption[] {
    const index = DARTBOARD_BANDS.findIndex(band => band.kind === kind);
    const inner = DARTBOARD_BANDS[index - 1]?.outerRadius ?? 0;
    const radius = (inner + DARTBOARD_BANDS[index].outerRadius) / 2;
    const dart = scoringDartAt({ x: radius * Math.sin(angle), y: -radius * Math.cos(angle) });
    return dart ? [{ label, dart }] : [];
}

/** Assisted markers sit at the centre of the chosen scoring region. */
export function assistedSelectionAt(point: DartboardPoint) {
    const hit = hitTestDartboard(point.x, point.y);
    if (hit.kind !== 'hit') return null;
    if (hit.landing.kind === 'bull') {
        return {
            title: 'Choose bull score',
            options: [...assistedOption('outer-bull', 0, '25'), ...assistedOption('bullseye', 0, '50')],
        };
    }
    const { segment } = hit.landing;
    const sector = DARTBOARD_SECTORS.find(candidate => candidate.segment === segment);
    if (!sector) return null;
    const angle = (sector.startAngle + sector.endAngle) / 2;
    return {
        title: `Choose a multiplier for ${segment}`,
        options: [
            ...assistedOption('outer-single', angle, 'Single'),
            ...assistedOption('double', angle, 'Double'),
            ...assistedOption('treble', angle, 'Treble'),
        ],
    };
}

type PointerId = number | string;
export type PrecisionGesture = { pointerId: PointerId; point: DartboardPoint };
export type PrecisionEvent =
    | { kind: 'start' | 'move' | 'release'; pointerId: PointerId; point: DartboardPoint }
    | { kind: 'cancel'; pointerId?: PointerId };

type PrecisionResult = {
    gesture: PrecisionGesture | null;
    dart: ReturnType<typeof scoringDartAt>;
};

/** Only the pointer that started a gesture can finish it. Release uses its final point. */
export function updatePrecisionGesture(gesture: PrecisionGesture | null, event: PrecisionEvent): PrecisionResult {
    if (event.kind === 'start' && !gesture) {
        const hit = hitTestDartboard(event.point.x, event.point.y);
        if (hit.kind === 'hit' || hit.kind === 'miss') {
            return { gesture: { pointerId: event.pointerId, point: event.point }, dart: null };
        }
    }
    if (!gesture || (event.pointerId !== undefined && event.pointerId !== gesture.pointerId)) {
        return { gesture, dart: null };
    }
    switch (event.kind) {
        case 'move': {
            const { x, y } = event.point;
            const next = Number.isFinite(x) && Number.isFinite(y) ? { pointerId: event.pointerId, point: event.point } : null;
            return { gesture: next, dart: null };
        }
        case 'release':
            return { gesture: null, dart: scoringDartAt(event.point) };
        case 'cancel':
            return { gesture: null, dart: null };
        default:
            return { gesture, dart: null };
    }
}
