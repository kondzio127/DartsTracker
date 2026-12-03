import { hitTestDartboard, toDartboardInput } from './dartboardGeometry';
import type { DartboardHit } from './dartboardGeometry';
import { validateDetailedDartInput } from './scoringValidation';
import type { BoardTarget, DetailedDartInput } from '../types/scoring';

export type DartboardInputMode = 'direct' | 'precision' | 'assisted';
export type DartboardPoint = { x: number; y: number };
type ScoringRegion = Extract<DartboardHit, { kind: 'hit' }>['region'];

/** Selection coordinates position a marker on screen. */
export type DartboardSelection = DartboardPoint & { region: ScoringRegion };
export type BoardDartSubmission = { input: DetailedDartInput; selection?: DartboardSelection };
export type SubmitBoardDart = (dart: BoardDartSubmission) => void;

export function singleDartSubmission(submit: SubmitBoardDart): SubmitBoardDart {
    let consumed = false;
    return dart => {
        if (consumed) return;
        consumed = true;
        submit(dart);
    };
}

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

type AssistedOption = { label: string; dart: BoardDartSubmission };

function assistedOption(label: string, landing: BoardTarget): AssistedOption[] {
    const input: DetailedDartInput = { kind: 'dart', source: 'dartboard', landing };
    return validateDetailedDartInput(input).valid ? [{ label, dart: { input } }] : [];
}

/** The initial tap chooses the sector. The option supplies the observed landing without a point. */
export function assistedSelectionAt(point: DartboardPoint) {
    const hit = hitTestDartboard(point.x, point.y);
    if (hit.kind !== 'hit') return null;
    if (hit.landing.kind === 'bull') {
        return {
            title: 'Choose bull score',
            options: [
                ...assistedOption('25', { kind: 'bull', multiplier: 1 }),
                ...assistedOption('50', { kind: 'bull', multiplier: 2 }),
            ],
        };
    }
    const { segment } = hit.landing;
    return {
        title: `Choose a multiplier for ${segment}`,
        options: [
            ...assistedOption('Single', { kind: 'number', segment, multiplier: 1 }),
            ...assistedOption('Double', { kind: 'number', segment, multiplier: 2 }),
            ...assistedOption('Treble', { kind: 'number', segment, multiplier: 3 }),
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
