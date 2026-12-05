import type { BoardNumber, DetailedDartInput, IntendedTarget } from './scoring';

export type ClockTarget = Extract<IntendedTarget, { kind: 'any-ring' }>;
export type PracticeLandingInput = Omit<DetailedDartInput, 'intendedTarget'>;
export type ReportedTargetOutcome = 'hit' | 'target-missed';
export type PracticeObservation = PracticeLandingInput | { readonly kind: 'reported-outcome'; readonly outcome: ReportedTargetOutcome };
export type PracticeAttempt = {
    readonly ordinal: number;
    readonly playerId: string;
    readonly input: PracticeObservation & { readonly intendedTarget: ClockTarget };
};

type SessionStatus =
    | { status: 'active' | 'paused' }
    | { status: 'abandoned'; endedAt: string }
    | { status: 'completed'; endedAt: string; winnerPlayerId: string };

export type PracticeSession = SessionStatus & {
    readonly id: string;
    readonly mode: 'around-the-clock';
    readonly rulesRevision: 1;
    readonly playerIds: readonly string[];
    readonly createdAt: string;
    readonly nextOrdinal: number;
    readonly attempts: readonly PracticeAttempt[];
};

export type PracticeData = {
    readonly version: 1 | 2;
    readonly current?: PracticeSession;
    readonly history: readonly PracticeSession[];
    readonly reviewSessionId?: string;
};

export type ClockProgress = {
    readonly completedTargets: Readonly<Record<string, number>>;
    readonly playerIndex: number;
    readonly dartSlot: number;
    readonly winnerPlayerId?: string;
};

export type ClockTurn = { playerId: string; dartSlot: number; target: ClockTarget };

export function clockTarget(segment: number): ClockTarget {
    return { kind: 'any-ring', segment: segment as BoardNumber };
}
