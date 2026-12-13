import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createApplicationReads } from '../applicationReads';
import { undoLastDart } from '../../engine/x01';
import type { RepositoryDatabase } from '../repositories/commandProtocol';
import type { TransactionRequest } from '../databaseOwner';
import { archive, createVerificationOwner, digestRows, inspectSchema, length64, readOwnedSnapshot, Refusal, requireProof, seal, validateIdentity, type Identity } from './snapshot';
export { createVerificationOwner };
import { Ledger, equal, fits, idValue, integer, list, origin, type EvidenceNode } from './evidence';
import { reconstruct, member, SourceFailure } from './source';
import { classic } from './classic';
import { practice } from './practice';
import { x01 } from './x01';

const stateKeys = 'players matches currentMatch currentLegId currentLegState currentLegWins aroundTheClockSessions aroundTheClockPlayerIds ' +
    'aroundTheClockStatesByPlayer aroundTheClockCurrentPlayerIndex aroundTheClockDartInTurn aroundTheClockStartedAt ' +
    'aroundTheClockWinnerPlayerId aroundTheClockUndoStack practice';
function interpret(ledger: Ledger, root: EvidenceNode) {
    const envelope = ledger.fields(root, 'version?:0-4 state:o');
    const version = ledger.get(root, 'version');
    const state = member(root, 'state');
    if (!state || state.kind !== 'object' || (root.members?.has('version') && !integer(version, 0, 4))) {
        ledger.block('envelope-uninspectable', root);
        ledger.compatibility.push({ kind: 'opaque', origin: origin(ledger.archive, root) });
        return;
    }
    if (!envelope) ledger.block('envelope-members-unresolved', root);
    const known = ledger.fields(state, '', true, stateKeys);
    const recognizable = ['players', 'matches', 'aroundTheClockSessions'].some(k => member(state, k)?.kind === 'array') ||
        (member(state, 'currentMatch')?.kind === 'object' && member(state, 'currentLegState')?.kind === 'object' && member(state, 'currentLegId')?.kind === 'string') ||
        (member(state, 'aroundTheClockPlayerIds')?.kind === 'array' && member(state, 'aroundTheClockStatesByPlayer')?.kind === 'object' &&
            member(state, 'aroundTheClockStartedAt')?.kind === 'string');
    if (!version && !recognizable) {
        ledger.block('early-envelope-unrecognized', state);
        ledger.compatibility.push({ kind: 'opaque', origin: origin(ledger.archive, root) });
        return;
    }
    if (!known) ledger.block('state-members-unresolved', state);
    for (const k of ['players', 'matches', 'aroundTheClockSessions']) if (state.members?.has(k) && member(state, k)?.kind !== 'array') {
        ledger.block('source-collection-unresolved', member(state, k) ?? state);
    }
    ledger.fields(state, 'players?:a matches?:a currentMatch?:o currentLegId?:s currentLegState?:o aroundTheClockSessions?:a aroundTheClockPlayerIds?:a ' +
        'aroundTheClockStatesByPlayer?:o aroundTheClockCurrentPlayerIndex?:0-3 aroundTheClockDartInTurn?:0-2 aroundTheClockStartedAt?:date ' +
        'aroundTheClockWinnerPlayerId?:s aroundTheClockUndoStack?:a practice?:o', true, stateKeys);
    const players = list(member(state, 'players'));
    const ids = ledger.ids(players);
    for (const p of players) {
        const ok = ledger.fields(p, 'id:s name:text nickname?:text flag?:text isHidden?:b createdAt:date', false);
        const id = ledger.get(p, 'id');
        if (ok && idValue(id) && ids.get(id) === 1 && fits(id)) {
            ledger.players.add(id);
            ledger.item(p, 'player', 'normalized');
            ledger.bind(p, 'players', [id]);
            const o = ledger.object(p);
            if (!p.members?.has('isHidden')) ledger.observe(p, 'isHidden', undefined, 'derived', 2);
            ledger.row('players', id, String(o.name), typeof o.nickname === 'string' ? o.nickname : null, typeof o.flag === 'string' ? o.flag : null, Number(o.isHidden ?? false), String(o.createdAt));
            ledger.gameplayGroups++;
        } else {
            if (idValue(id) && ids.get(id) !== 1) ledger.observe(p, 'id', member(p, 'id'), 'compatibility', 5, 'contradictory');
            ledger.item(p, 'player', 'compatibility');
            ledger.compatibility.push({ kind: 'opaque', origin: origin(ledger.archive, p) });
        }
    }
    // Establish the verified frame horizon before attaching either of the other workspace tokens.
    classic(ledger, state);
    x01(ledger, state);
    practice(ledger, state);
}


function compareReport(expected: Record<string, unknown>, report: unknown) {
    requireProof(report && typeof report === 'object', 'candidate-report');
    for (const [k, v] of Object.entries(expected)) {
        let got = (report as Record<string, unknown>)[k];
        if (['blockers', 'compatibility', 'generatedIdentities', 'duplicateWitnesses'].includes(k) && Array.isArray(v)) {
            requireProof(Array.isArray(got) && got.length === v.length, 'report-' + k);
            // Lists of anchored records can be produced in different domain traversal orders.
            const key = (x: unknown) => {
                const r = x as { origin?: { nodeId: number }; nodeId?: number; code?: string; target?: string };
                return [r.origin?.nodeId ?? r.nodeId ?? -1, r.code ?? '', r.target ?? ''].join('/');
            };
            const normalize = (records: unknown[]) => records.map(record => {
                if (record && typeof record === 'object' && 'firstExcluded' in record && record.firstExcluded === undefined) {
                    const { firstExcluded: _absent, ...rest } = record;
                    return rest;
                }
                return record;
            }).sort((x, y) => key(x).localeCompare(key(y), 'en'));
            requireProof(equal(normalize(v), normalize(got)), 'report-' + k);
        } else requireProof(equal(v, got), 'report-' + k);
    }
}
function readOnlyRepository(db: DatabaseSync): RepositoryDatabase {
    function read(r: TransactionRequest) {
        requireProof(r.kind === 'first' || r.kind === 'all', 'restore-write');
        const sql = db.prepare(r.sql);
        return r.kind === 'first' ? sql.get(...r.params ?? []) ?? null : sql.all(...r.params ?? []);
    }
    // The connection is already inside the one pinned read transaction.
    return { query: async (r: TransactionRequest) => read(r), transaction: async requests => requests.map(read) } as RepositoryDatabase;
}

export interface VerificationRequest {
    /** Caller exclusively controls the closed private stage and its sidecars for this call. */
    owner: ReturnType<typeof createVerificationOwner>;
    expected: Identity;
    report: unknown;
    signal?: AbortSignal;
    /** Desktop observer for bounded timing, interruption and race testing. */
    checkpoint?: (phase: 'snapshot' | 'reopen' | 'parsed' | 'reconciled' | 'digested') => void;
}
interface Established {
    schema?: number;
    integrity?: 'ok';
    authority?: 'unpublished';
    sourceDigest?: string;
    stageDigest?: string;
    observed?: { archiveId: string; sourceFenceEpoch: string };
}
async function inspect(db: DatabaseSync, request: VerificationRequest, reopen: boolean, established: Established) {
    const { expected: id } = request;
    inspectSchema(db);
    Object.assign(established, { schema: 5, integrity: 'ok', authority: 'unpublished' });
    request.checkpoint?.(reopen ? 'reopen' : 'snapshot');
    const source = archive(db, id);
    Object.assign(established, { sourceDigest: source.digest, observed: { archiveId: id.archiveId, sourceFenceEpoch: id.sourceFenceEpoch } });
    let nodes: EvidenceNode[] = [];
    let failure: SourceFailure | undefined;
    if (source.text !== null) {
        try { nodes = reconstruct(source.text); }
        catch (e) {
            if (!(e instanceof SourceFailure)) throw e;
            failure = e;
        }
    }
    request.checkpoint?.('parsed');
    const ledger = new Ledger(id.archiveId, source.text ?? '', nodes);
    if (failure) ledger.blockers.push({ code: failure.code, offset: failure.offset });
    if (nodes[0]) interpret(ledger, nodes[0]);
    ledger.finalize();
    request.checkpoint?.('reconciled');
    const { digest, counts } = digestRows(db, (t, r) => ledger.check(t, r), request.signal);
    established.stageDigest = digest;
    ledger.finish();
    request.checkpoint?.('digested');
    requireProof(!id.stageDigest || digest === id.stageDigest, 'expected-stage-digest');
    const cursor = 1 + source.chunks + nodes.length + ledger.items.size + ledger.bindings + ledger.decisionCount + ledger.gameplayGroups + 1;
    seal(db, id, source.digest, digest, cursor);
    const baseline = Math.max(1, ledger.frames);
    const reads = createApplicationReads(readOnlyRepository(db));
    const bootstrap = await reads.inspectPrivateHistoricalBootstrap(baseline, ledger.frames);
    requireProof(bootstrap.baseline === baseline && bootstrap.floor === baseline && bootstrap.playableFrames === ledger.frames, 'restore-bootstrap');
    const restored = await reads.restore();
    const x = restored.activeX01;
    const c = restored.classic;
    const p = restored.activePractice.workspace;
    const session = restored.activePractice.review ?? restored.activePractice.current;
    requireProof(equal(ledger.restoredX01, x ? {
        match: x.context.matchId, leg: x.context.legId, token: x.context.inputRevision,
        actor: x.leg.currentPlayerId, before: x.leg.turnStartRemaining, status: x.leg.turnStatus, scores: x.leg.scoresByPlayer,
        draft: x.leg.turnDarts, visits: x.leg.visits.map(v => v.id)
    } : null), 'restore-x01');
    requireProof(equal(ledger.restoredClassic, c ? {
        id: c.context.workspaceId, token: c.context.inputRevision, roster: c.playerIds,
        index: c.playerIndex, slot: c.context.dartSlot, depth: c.undoDepth, result: c.completedSessionId ?? null, states: c.statesByPlayer
    } : null), 'restore-classic');
    requireProof(equal(ledger.restoredPractice, p && session ? {
        id: session.id, status: session.status, roster: session.playerIds,
        next: session.nextOrdinal, token: p.token.inputRevision, attempts: session.attempts, review: !!restored.activePractice.review,
        targets: p.progress.completedTargets, winner: p.progress.winnerPlayerId ?? null, index: p.progress.playerIndex, slot: p.progress.dartSlot
    } : null), 'restore-practice');
    if (x) {
        let leg = x.leg;
        for (const step of ledger.draftUndo) {
            leg = undoLastDart(leg);
            requireProof(leg.turnDarts.length === step.count && leg.turnStatus === step.status &&
                leg.scoresByPlayer[leg.currentPlayerId] === step.remaining, 'restore-x01-undo');
        }
    }
    const itemCounts: Record<string, Record<string, number>> = {};
    const duplicates: { nodeId: number; canonicalNodeId: number; kind: string }[] = [];
    for (const [nodeId, it] of ledger.items) {
        const counts = itemCounts[it.kind] ??= {};
        counts[it.disposition] = (counts[it.disposition] ?? 0) + 1;
        if (it.witness !== null) duplicates.push({ nodeId, canonicalNodeId: it.witness, kind: it.kind });
    }
    const evidence = {
        archiveId: id.archiveId, sourceKey: id.sourceKey, sourceFenceEpoch: id.sourceFenceEpoch, sourceDigest: source.digest,
        present: source.text !== null, sourceCodeUnits: source.units, sourceBytes: 2 * source.units, codecVersion: 1, schemaVersion: 5,
        mappingVersion: id.mappingVersion, importerVersion: id.importerVersion, stagingDigest: digest, bootstrapRevision: baseline, receiptFloor: baseline,
        playableClassicFrames: ledger.frames, itemCounts, compatibility: ledger.compatibility, blockers: ledger.blockers,
        coverage: ledger.coverage, duplicateWitnesses: duplicates, generatedIdentities: ledger.generatedIdentities, historyPositions: ledger.lanes
    };
    compareReport(evidence, request.report);
    const diagnostics = (request.report as { verification?: { integrity?: unknown; foreignKeys?: unknown } }).verification;
    requireProof(diagnostics?.integrity === 'ok' && diagnostics.foreignKeys === 'ok', 'report-integrity');
    const manifestMaterial = [id.archiveId, id.sourceKey, id.sourceFenceEpoch, 1, Number(source.text !== null), source.units, source.digest,
    id.authorityEpoch, 5, id.mappingVersion, id.importerVersion, 1, baseline, baseline, id.reconciliationId, digest];
    const frame = Buffer.from(JSON.stringify(manifestMaterial), 'utf16le');
    const manifestDigest = createHash('sha256').update('DartsTracker/manifest/1\0', 'ascii').update(length64(frame.length)).update(frame).digest('hex');
    const xs = ledger.stats.x01;
    const cs = ledger.stats.classic;
    const ps = ledger.stats.standard;
    const eligibility = {
        threeDartAverage: xs.averageDarts ? 3 * xs.averagePoints / xs.averageDarts : null,
        standardAccuracy: ps.replayed ? ps.hits / ps.replayed : null, detailedCoverage: ps.replayed ? ps.detailed / ps.replayed : null,
        classicAggregateDarts: cs.sessionDartObservations ? cs.recordedSessionDarts : null,
        excludedVisits: xs.visits - xs.creditedVisits, excludedDartCounts: xs.unknownCountVisits,
        firstNineEligibleDarts: xs.firstNineDarts, winningLegsWithDartCount: xs.winningLegsWithDartCount
    };
    return {
        outcome: ledger.blockers.length ? 'verified-blocked' as const : 'eligible-for-review' as const, eligibility,
        observed: { archiveId: id.archiveId, sourceFenceEpoch: id.sourceFenceEpoch }, expected: id, sourceDigest: source.digest, stageDigest: digest,
        counts, itemCounts, coverage: ledger.coverage, statistics: ledger.stats, historyPositions: ledger.lanes, workspaceTokens: ledger.tokens,
        bootstrap, firstFutureRevision: baseline + 1, receipts: 0, cursor, blockers: ledger.blockers,
        compatibility: ledger.compatibility, duplicateWitnesses: duplicates, generatedIdentities: ledger.generatedIdentities,
        manifestMaterial, manifestDigest, integrity: 'ok', foreignKeys: 'ok', schema: 5, authority: 'unpublished', verifierVersion: 1, framingVersion: 1
    };
}

export async function verifyHistoricalStage(request: VerificationRequest) {
    const established: Established = {};
    let expected: Identity | undefined;
    try {
        const { archiveId, sourceKey, sourceFenceEpoch, authorityEpoch, reconciliationId, sourceDigest, stageDigest,
            schemaVersion, codecVersion, mappingVersion, importerVersion, framingVersion } = request.expected;
        expected = {
            archiveId, sourceKey, sourceFenceEpoch, authorityEpoch, reconciliationId, sourceDigest, stageDigest,
            schemaVersion, codecVersion, mappingVersion, importerVersion, framingVersion
        };
        validateIdentity(expected);
        const input = { ...request, expected };
        let first: Awaited<ReturnType<typeof inspect>> | undefined;
        const result = await readOwnedSnapshot(request.owner, expected.authorityEpoch, async (db, reopen) => {
            const result = await inspect(db, input, reopen, established);
            if (reopen) requireProof(equal(first, result), 'reopen-mismatch'); else first = result;
            return result;
        }, request.signal);
        return { ...result, ownership: 'desktop-private-snapshot', reopened: true };
    } catch (e) {
        return {
            outcome: 'refused' as const, reason: e instanceof Refusal ? e.code : 'read-failure', node: e instanceof Refusal ? e.node : undefined,
            expected, established, reopened: false
        };
    }
}
