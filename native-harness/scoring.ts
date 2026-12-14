import type { CommandMap, GameCommand } from '../src/application/pendingCommand';
import type { CommandBody } from '../src/application/persistenceCoordinator';
import type { openHarness } from './bridge';

type Harness = Awaited<ReturnType<typeof openHarness>>;
type Coordinator = Harness['coordinator'];

export async function verifyScoring(c: Coordinator, assertForeground: () => void) {
    const start = c.publication().revision;
    if (start !== 0) throw new Error('Use a fresh synthetic scoring namespace');
    const now = new Date().toISOString();
    async function step<D extends GameCommand['domain']>(
        domain: D,
        command: (meta: { id(): string; now: string }) => CommandBody<CommandMap[D]>,
    ) {
        assertForeground();
        const prepared = c.prepare(domain, c.publication().revision, command);
        const outcome = await c.submit(prepared as GameCommand, c.captureInput(domain));
        if (outcome.status !== 'committed' || outcome.cleanupPending) throw new Error('Scoring command did not settle: ' + outcome.status);
        if (!await c.refresh(true) || !c.publication().coherent) throw new Error('Coherent scoring restoration failed');
    }
    await step('player', () => ({ kind: 'create', player: { id: 'synthetic-player', name: 'Café 🎯', createdAt: now } }));
    const playerIds = ['synthetic-player'];
    await step('x01', () => ({ kind: 'start-match', matchId: 'manual', legId: 'leg', now,
        config: { playerIds, startScore: 40, bestOfLegs: 1, visitCompletionPolicy: 'manual' } }));
    let x01 = c.publication().coherent!.x01!;
    const metadata = { visitId: 'forty', nextLegId: 'next-leg', now };
    await step('x01', () => ({ kind: 'record-dart', context: x01.context,
        input: { kind: 'dart', landing: { kind: 'number', segment: 20, multiplier: 2 }, source: 'keypad' }, metadata }));
    x01 = c.publication().coherent!.x01!;
    await step('x01', () => ({ kind: 'confirm-visit', context: x01.context, metadata }));

    await step('classic', () => ({ kind: 'start', workspaceId: 'classic', playerIds, maxTarget: 1, now }));
    let classic = c.publication().coherent!.classic!;
    await step('classic', () => ({ kind: 'dart', context: classic.context, hit: true, historyId: 'classic-win', now }));
    classic = c.publication().coherent!.classic!;
    if (classic.winnerPlayerId !== playerIds[0]) throw new Error('Classic did not record a winning frame');
    await step('classic', () => ({ kind: 'undo', context: classic.context }));

    await step('standard-practice', () => ({ kind: 'start', sessionId: 'standard', playerIds, now }));
    for (let target = 1; target <= 20; target++) {
        const data = c.publication().coherent!;
        const context = 'activePractice' in data ? data.activePractice.workspace?.input : undefined;
        if (context?.target.segment !== target) {
            throw new Error('Standard did not restore target ' + target);
        }
        await step('standard-practice', () => ({ kind: 'record', context, input: { kind: 'reported-outcome', outcome: 'hit' }, now }));
    }
}

export async function proveScoring(c: Coordinator) {
    const state = c.publication().coherent;
    if (!state || !('activePractice' in state) || state.activePractice.review?.attempts.length !== 20 ||
        state.classic?.statesByPlayer['synthetic-player']?.dartsThrown !== 0) {
        throw new Error('Standard review or Classic winning Undo did not restore');
    }
    if (!await c.loadHistory({ domain: 'x01', id: 'manual' }) || !await c.loadHistory({ domain: 'classic' })) {
        throw new Error('History did not restore');
    }
    const histories = c.publication().histories;
    const x01 = histories.x01;
    const classic = histories.classic;
    if (x01?.domain !== 'x01' || x01.rows[0]?.legs[0]?.visits.length !== 1 ||
        x01.rows[0].legs[0].visits[0].totalScore !== 40 || classic?.rows.length !== 0) {
        throw new Error('Manual checkout or Classic history disagrees');
    }
}
