import type { ApplicationHistory, ApplicationRestoration } from '../src/database/applicationReads';
import type { openFreshRuntime } from '../src/database/freshGameRuntime';
import type { CoordinatorResult } from '../src/application/persistenceCoordinator';
import type { GameCommand } from '../src/application/pendingCommand';
import type { PracticeCommand, PracticeInputContext } from '../src/application/practiceOperations';
import type { X01MatchConfig, X01OperationResult } from '../src/application/x01Operations';
import type { X01InputContext } from '../src/store/gameStore';
import type { DetailedDartInput } from '../src/types/scoring';
import type { PracticeData, PracticeObservation } from '../src/types/practice';
import type { Player } from '../src/types/domain';

type Runtime = Awaited<ReturnType<typeof openFreshRuntime>>;
type Phase = 'starting' | 'fresh' | 'recovering' | 'retry' | 'locked' | 'ready' | 'saving';
type Meta = { id(): string; now: string };
const metadata = ({ id, now }: Meta) => ({ visitId: id(), nextLegId: id(), now });

export function createGameplay(open: (enroll: boolean) => Promise<Runtime | null>) {
    let runtime: Runtime | undefined;
    let phase: Phase = 'starting';
    let busy = false;
    let pauseAfterSave: { sessionId: string; resolve(saved: boolean): void } | undefined;
    let view: ReturnType<typeof project> | undefined;
    const listeners = new Set<() => void>();
    function publish(next: Phase) {
        phase = next;
        listeners.forEach(fn => fn());
    }
    function snapshot(): ReturnType<typeof project> {
        if (!view) throw Error('Gameplay has not restored');
        return view;
    }

    // Only the controller owns the runtime. Navigation never owns a pending promise.
    async function run(action?: GameCommand, enroll = false) {
        if (busy || (!action && phase === 'ready') || (action && phase !== 'ready') || (enroll && phase !== 'fresh')) return false;
        busy = true;
        const previous = phase;
        const retry = phase === 'retry';
        const started = performance.now();
        publish(action ? 'saving' : 'recovering');
        try {
            let result: CoordinatorResult;
            if (!runtime) {
                const opened = await open(enroll);
                if (!opened) {
                    if (enroll || previous !== 'starting') throw Error('Missing installation evidence');
                    publish('fresh');
                    return false;
                }
                runtime = opened;
                result = runtime.recovery;
            } else {
                const c = runtime.coordinator;
                // Blur itself requests a pause. Its durable session token and revision
                // still apply when navigation invalidates the old scoring gesture.
                const lease = action && action.command.kind !== 'pause' ? c.captureInput(action.domain) : undefined;
                result = action ? await c.submit(action, lease)
                    : retry ? await c.retryPending() : await c.recover();
            }
            const reconciled = performance.now();
            const c = runtime.coordinator;
            if (result.status === 'retryable') {
                publish('retry');
                return false;
            }
            if (result.status !== 'idle' && result.status !== 'committed' && result.status !== 'rejected') {
                throw Error('Unresolved command: ' + result.status);
            }
            if (c.publication().coherent?.revision !== c.publication().revision || c.needsRestoration()) {
                if (!await c.refresh(true)) throw Error('Restoration superseded');
            }
            if (c.isBlocked()) throw Error('Receipt or restoration pending');
            const { coherent, revision } = c.publication();
            let data = coherent;
            if (!data || !('activePractice' in data) || data.revision !== revision) throw Error('Incomplete projection');
            // Markers are keyed by dart object identity. Keep only the verified
            // prefix of the same editable visit when SQLite rebuilds the leg.
            const prior = view?.data.activeX01;
            const active = data.activeX01;
            if (prior && active && action?.domain === 'x01' && result.status === 'committed'
                && ['record-dart', 'undo-dart'].includes(action.command.kind)
                && prior.context.legId === active.context.legId && prior.leg.visits.length === active.leg.visits.length) {
                const turnDarts = active.leg.turnDarts.map((dart, i) => {
                    const old = prior.leg.turnDarts[i];
                    return old?.segment === dart.segment && old.multiplier === dart.multiplier && old.score === dart.score ? old : dart;
                });
                data = { ...data, activeX01: { ...active, leg: { ...active.leg, turnDarts } } };
            }
            const history = await histories(data, action);
            view = project(data, history);
            console.info('SQLite gameplay', action?.command.kind ?? 'open/recover', result.status, revision,
                'reconciled ms', Math.round(reconciled - started), 'ready ms', Math.round(performance.now() - started));
            publish('ready');
            return result.status === 'committed';
        } catch (error) {
            console.info('SQLite unavailable', String(error));
            publish('locked');
            return false;
        } finally {
            busy = false;
            const pause = pauseAfterSave;
            pauseAfterSave = undefined;
            if (pause) {
                // Blur may arrive after a dart has dispatched. Rebind only the pause
                // to the verified revision of the same unfinished session.
                const screen = view?.screen;
                if (phase === 'ready' && screen) {
                    void screen.changePractice({ type: 'pause', sessionId: pause.sessionId }).then(pause.resolve);
                } else pause.resolve(false);
            }
        }
    }

    // With a single writer, unchanged archives can be retained across draft darts.
    async function histories(data: ApplicationRestoration, action?: GameCommand): Promise<ApplicationHistory> {
        const c = runtime!.coordinator;
        const old = view;
        const result = old ? { ...old.history } : { matches: [], practiceSessions: [], classicSessions: [] };
        const domains = ['x01', 'classic', 'standard-practice'] as const;
        if (old && action && data.revision === old.data.revision) return old.history;
        for (const domain of domains) {
            if (old && action && data.revision === old.data.revision + 1) {
                if (domain !== action.domain) continue;
                if (domain === 'classic' && old.data.classic?.completedSessionId === data.classic?.completedSessionId) continue;
                if (action.domain === 'standard-practice') {
                    const kind = action.command.kind;
                    const changed = kind === 'abandon' || kind === 'undo-winning'
                        || (kind === 'start' && !!old.data.activePractice.current)
                        || (kind === 'record' && !!data.activePractice.review);
                    if (!changed) continue;
                }
                if (domain === 'x01' && data.activeX01 && old.data.activeX01?.context.legId === data.activeX01.context.legId
                    && action.command.kind !== 'delete-match') continue;
            }
            if (!await c.loadHistory({ domain })) throw Error('History superseded');
            const page = c.publication().histories[domain];
            if (!page || page.revision !== data.revision) throw Error('Inconsistent history');
            switch (page.domain) {
                case 'classic': result.classicSessions = page.rows; break;
                case 'standard-practice': result.practiceSessions = page.rows; break;
                case 'x01': result.matches = page.rows; break;
            }
        }
        return result;
    }

    function project(data: ApplicationRestoration, history: ApplicationHistory) {
        const c = runtime!.coordinator;
        const { activeX01: active, classic, activePractice: standard, revision } = data;
        const practice: PracticeData = { version: standard.version, current: standard.current,
            reviewSessionId: standard.review?.id, history: history.practiceSessions };
        const context = active?.context;
        const token = standard.workspace?.token;
        const state = {
            players: data.players, matches: history.matches, currentMatch: active?.match, currentLegState: active?.leg,
            currentLegId: context?.legId, currentLegWins: active?.legWinsByPlayer ?? {},
            aroundTheClockPlayerIds: classic?.playerIds ?? [], aroundTheClockStartedAt: classic?.createdAt,
            aroundTheClockStatesByPlayer: classic?.statesByPlayer ?? {}, aroundTheClockCurrentPlayerIndex: classic?.playerIndex ?? 0,
            aroundTheClockDartInTurn: classic?.context.dartSlot ?? 0, aroundTheClockWinnerPlayerId: classic?.winnerPlayerId,
            aroundTheClockUndoStack: { length: classic?.undoDepth ?? 0 }, aroundTheClockSessions: history.classicSessions, practice,
        };
        function send(action: GameCommand): Promise<boolean> {
            return view?.state === state ? run(action) : Promise.resolve(false);
        }
        function current(input: X01InputContext) {
            return input.legSnapshot === active?.leg && input.matchId === context?.matchId
                && input.legId === context.legId && input.playerId === context.playerId;
        }
        async function score(input: X01InputContext, kind: 'record-dart' | 'confirm-visit' | 'end-visit',
            dart?: DetailedDartInput): Promise<X01OperationResult | undefined> {
            if (!context || !current(input)) return;
            const saved = await send(c.prepare('x01', revision, meta => kind === 'record-dart'
                ? { kind, context, input: dart!, metadata: metadata(meta) }
                : { kind, context, metadata: metadata(meta) }));
            if (!saved) return;
            const next = snapshot().state;
            const matchFinished = !next.currentMatch;
            return { state: next, matchFinished, matchId: context.matchId,
                outcome: matchFinished ? 'match-completed' : next.currentLegId !== context.legId ? 'leg-completed'
                    : next.currentLegState?.turnDarts.length ? 'dart-recorded' : 'visit-completed' };
        }
        const actions = {
            addPlayer: (name: string, nickname?: string, flag?: string) => send(c.prepare('player', revision, ({ id, now }) =>
                ({ kind: 'create', player: { id: id(), createdAt: now, name, nickname, flag, isHidden: false } }))),
            updatePlayer: (playerId: string, changes: Partial<Pick<Player, 'name' | 'nickname' | 'flag'>>) =>
                send(c.prepare('player', revision, () => ({ kind: 'edit', playerId, changes }))),
            togglePlayerHidden: (playerId: string) => send(c.prepare('player', revision, () =>
                ({ kind: 'set-hidden', playerId, hidden: !data.players.find(p => p.id === playerId)?.isHidden }))),
            startMatch: (config: X01MatchConfig) => send(c.prepare('x01', revision, ({ id, now }) =>
                ({ kind: 'start-match', matchId: id(), legId: id(), now, config }))),
            abandonMatch: async () => !!context && send(c.prepare('x01', revision, ({ now }) => ({ kind: 'abandon-match', context, now }))),
            deleteMatch: (matchId: string) => send(c.prepare('x01', revision, () => ({ kind: 'delete-match', matchId }))),
            recordDetailedDart: (dart: DetailedDartInput, input: X01InputContext) => score(input, 'record-dart', dart),
            endTurn: (legId: string, input: X01InputContext) => legId === context?.legId ? score(input, 'end-visit') : Promise.resolve(undefined),
            confirmX01Visit: (input: X01InputContext) => score(input, 'confirm-visit'),
            checkX01Confirmation: async () => undefined,
            undoDart: (input: X01InputContext, whole = false) => context && current(input) && send(c.prepare('x01', revision, () =>
                ({ kind: whole ? 'clear-visit' : active?.draft.length ? 'undo-dart' : 'reopen-visit', context }))),
            startAroundTheClock: (playerIds: string[], maxTarget = 20) => send(c.prepare('classic', revision, ({ id, now }) =>
                ({ kind: 'start', workspaceId: id(), playerIds, maxTarget, now }))),
            registerAroundTheClockDart: (hit: boolean) => classic && send(c.prepare('classic', revision, ({ id, now }) =>
                ({ kind: 'dart', context: classic.context, hit, historyId: id(), now }))),
            undoAroundTheClockDart: async () => !!classic && send(c.prepare('classic', revision, () => ({ kind: 'undo', context: classic.context }))),
            resetAroundTheClock: async () => !!classic && send(c.prepare('classic', revision, () => ({ kind: 'reset', context: classic.context }))),
            async changePractice(command: PracticeCommand): Promise<boolean> {
                const kind = command.type;
                if (command.type === 'start') {
                    if (command.replaceId !== standard.current?.id) return false;
                    return send(c.prepare('standard-practice', revision, ({ id, now }) =>
                        ({ kind: 'start', sessionId: id(), now, playerIds: command.playerIds, replace: token })));
                }
                if (!token || token.sessionId !== command.sessionId || kind === 'start') return false;
                if (kind === 'pause') {
                    if (standard.current?.status !== 'active' || view?.state !== state) return false;
                    if (busy && phase === 'saving') {
                        if (pauseAfterSave) return false;
                        return new Promise(resolve => { pauseAfterSave = { sessionId: command.sessionId, resolve }; });
                    }
                }
                return send(c.prepare('standard-practice', revision, ({ now }) => kind === 'abandon'
                    ? { kind, context: token, now } : { kind, context: token }));
            },
            async recordPracticeAttempt({ displayed, turn }: PracticeInputContext, input: PracticeObservation) {
                const target = standard.workspace?.input;
                if (!target || displayed !== standard.current || target.playerId !== turn.playerId
                    || target.dartSlot !== turn.dartSlot || target.target.segment !== turn.target.segment) return;
                if (!await send(c.prepare('standard-practice', revision, ({ now }) => ({ kind: 'record', context: target, input, now })))) return;
                const next = snapshot().data.activePractice;
                const attempts = (next.current ?? next.review)?.attempts;
                const attempt = attempts?.[attempts.length - 1];
                return attempt && { attempt };
            },
            retryPracticeSave: () => undefined,
        };
        return { data, history, state, screen: { ...state, ...actions } };
    }
    return {
        start: () => run(), initialize: () => run(undefined, true),
        phase: () => phase, screen: () => snapshot().screen,
        subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
        invalidate() {
            if (!runtime || !view) return;
            for (const domain of ['player', 'classic', 'standard-practice', 'x01'] as const) runtime.coordinator.invalidateInput(domain);
            view = project(view.data, view.history);
            publish(phase);
        },
    };
}
