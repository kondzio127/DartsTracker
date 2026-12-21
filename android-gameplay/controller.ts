import { checkoutOf, type Checkout } from '../src/application/checkoutCorrection';
import type { ApplicationHistory, ApplicationRestoration } from '../src/database/applicationReads';
import type { openFreshRuntime } from '../src/database/freshGameRuntime';
import type { CoordinatorResult } from '../src/application/persistenceCoordinator';
import type { CommandDomain, GameCommand } from '../src/application/pendingCommand';
import { capturePracticeInput, changePractice, recordPracticeAttempt,
    type PracticeCommand, type PracticeInputContext } from '../src/application/practiceOperations';
import { endX01Turn, recordX01Dart, resolveVisitCompletionPolicy,
    type X01ApplicationState, type X01MatchConfig, type X01OperationResult } from '../src/application/x01Operations';
import { advanceClassicTurn } from '../src/application/classicOperations';
import { applyAroundTheClockDart } from '../src/engine/aroundTheClock';
import { undoLastDart } from '../src/engine/x01';
import { undoLimit, type ClassicWorkspace } from '../src/database/repositories/classicWorkspace';
import type { X01InputContext } from '../src/store/gameStore';
import type { DetailedDartInput } from '../src/types/scoring';
import type { ClockTurn, PracticeData, PracticeObservation } from '../src/types/practice';
import type { Player } from '../src/types/domain';

type Runtime = Awaited<ReturnType<typeof openFreshRuntime>>;
type Phase = 'starting' | 'fresh' | 'recovering' | 'retry' | 'locked' | 'ready' | 'saving';
type Meta = { id(): string; now: string };
type Prepare = Runtime['coordinator']['prepare'];
const metadata = ({ id, now }: Meta) => ({ visitId: id(), nextLegId: id(), now });

/**
 * At most this many unacknowledged durable operations exist at once. One X01 visit (up to
 * three darts and its completion) is one operation; each practice attempt or control is one.
 * Further input is refused with a visible "Saving… wait" until the ordered writer catches up.
 */
export const MAX_PENDING = 9;
/** Unfinished X01 visit darts are checkpointed after this idle time, or at once on flush or navigation. */
export const CHECKPOINT_MS = 1500;
declare const __DEV__: boolean | undefined;

/** Local projection of unacknowledged input. It is never treated as durable. */
interface Working {
    x01?: X01ApplicationState;
    classic: ClassicWorkspace | null;
    practice: PracticeData;
}

interface Intent {
    domain: CommandDomain;
    kind: string;
    /** Applies the same domain rule as the repository. Absent for blocking boundaries. */
    apply?(w: Working): Working | undefined;
    /** The first dart of a visit, used to clear an unacknowledged visit locally. */
    visitStart?: boolean;
    /** Holds the scoring surface until acknowledged. */
    blocking: boolean;
    /** Final command against the committed revision. Undefined means the input no longer applies. */
    build(data: ApplicationRestoration, prepare: Prepare): GameCommand | undefined;
    /** X01 scoring input. Darts of one visit are saved together as one atomic command. */
    x01?: { dart?: DetailedDartInput; meta: ReturnType<typeof metadata>; visit: string; completes: boolean;
        matchId: string; legId: string; playerId: string };
    // Compact precondition for replay, including correction and boundary commands.
    matches?(working: Working): boolean;
    dispatched?: boolean;
    resolve(saved: boolean): void;
    settled: Promise<boolean>;
}

function same(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
    const left = Object.entries(a).filter(([, v]) => v !== undefined);
    const right = Object.entries(b).filter(([, v]) => v !== undefined);
    if (left.length !== right.length) return false;
    const other = b as Record<string, unknown>;
    return left.every(([k, v]) => same(v, other[k]));
}

const sameTurn = (a: ClockTurn, b: ClockTurn) =>
    a.playerId === b.playerId && a.dartSlot === b.dartSlot && a.target.segment === b.target.segment;

export function createGameplay(open: (enroll: boolean) => Promise<Runtime | null>, feedback?: (message: string) => void) {
    let runtime: Runtime | undefined;
    let phase: Phase = 'starting';
    let busy = false;
    let draining = false;
    let epoch = 0;
    let checkout: Checkout | undefined;
    let deferredInvalidation = false;
    let failure: string | undefined;
    let committed: { data: ApplicationRestoration; history: ApplicationHistory } | undefined;
    let view: ReturnType<typeof project> | undefined;
    const queue: Intent[] = [];
    // Committed scoring intents not yet reflected in `committed`. They are replayed with the
    // same domain rules until one coherent restoration catches up when the writer is idle.
    const settled: Intent[] = [];
    let inflight: { items: Intent[]; command: GameCommand; expectedRevision: number } | undefined;
    // Only an acknowledged prefix may advance the revision on which the tail depends.
    let queueRevision = 0;
    let retryBatch: typeof inflight;
    let rejectedPrefix = false;
    let deferredPause: string | undefined;
    let forceDrafts = false;
    let lastDraftAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Each physical gesture is admitted at most once.
    let displayedSnapshots = new WeakSet<object>();
    const used = new WeakSet<object>();
    // Screen actions keep their identity within one navigation epoch, so a commit
    // that changes nothing visible does not re-render subscribers.
    let actionProxy: { epoch: number; target: Record<string, (...args: never[]) => unknown>; actions: Record<string, unknown> } | undefined;
    const idleWaiters: (() => void)[] = [];
    const listeners = new Set<() => void>();
    // Items of one X01 visit share a key and are saved by one command.
    function operations() {
        let count = 0;
        let previous: string | undefined;
        for (const item of queue) {
            const key = item.x01?.visit;
            if (!key || key !== previous) count++;
            previous = key;
        }
        return count;
    }
    const held = () => queue.some(item => item.blocking) || operations() >= MAX_PENDING;
    function notify() { listeners.forEach(fn => fn()); }
    function publish(next: Phase) {
        phase = next;
        notify();
    }
    function settleIdle() {
        // A stopped writer (locked, retry) releases waiters; its evidence stays queued.
        if (draining || busy || (phase === 'ready' && (queue.length || inflight))) return;
        forceDrafts = false;
        idleWaiters.splice(0).forEach(fn => fn());
    }
    function snapshot(): ReturnType<typeof project> {
        if (!view) throw Error('Gameplay has not restored');
        return view;
    }
    function lock(reason: string) {
        failure = reason;
        console.info('SQLite gameplay locked', reason, 'unsaved', queue.length);
        publish('locked');
        settleIdle();
    }

    // One SQLite command through the unchanged durable protocol.
    type Outcome = { status: 'committed' | 'rejected' | 'idle' | 'stop'; commandId?: string; light?: boolean };
    async function execute(action: GameCommand | undefined, enroll: boolean, previous: Phase, light = false): Promise<Outcome> {
        const started = performance.now();
        try {
            let result: CoordinatorResult;
            if (!runtime) {
                const opened = await open(enroll);
                if (!opened) {
                    if (enroll || previous !== 'starting') throw Error('Missing installation evidence');
                    publish('fresh');
                    return { status: 'stop' };
                }
                runtime = opened;
                result = runtime.recovery;
            } else {
                const c = runtime.coordinator;
                const lease = action ? c.captureInput(action.domain) : undefined;
                result = action ? await c.submit(action, lease)
                    : previous === 'retry' ? await c.retryPending() : await c.recover();
            }
            const reconciled = performance.now();
            const c = runtime.coordinator;
            if (result.status === 'retryable') {
                publish('retry');
                return { status: 'stop' };
            }
            if (result.status !== 'idle' && result.status !== 'committed' && result.status !== 'rejected') {
                throw Error('Unresolved command: ' + result.status);
            }
            const commandId = result.status === 'committed' ? result.acknowledgement.commandId : undefined;
            // A committed ordinary scoring command needs no coherent restoration before the
            // next queued command: its domain snapshot carries the new context and revision.
            if (light && result.status === 'committed' && !c.needsRestoration() && !c.isBlocked()) {
                console.info('SQLite gameplay', action!.command.kind, 'committed', c.publication().revision,
                    'ack ms', Math.round(reconciled - started), 'pending', queue.length);
                return { status: 'committed', commandId, light: true };
            }
            if (c.publication().coherent?.revision !== c.publication().revision || c.needsRestoration()) {
                if (!await c.refresh(true)) throw Error('Restoration superseded');
            }
            if (c.isBlocked()) throw Error('Receipt or restoration pending');
            const { coherent, revision } = c.publication();
            const data = coherent;
            if (!data || !('activePractice' in data) || data.revision !== revision) throw Error('Incomplete projection');
            const history = await histories(data, action);
            committed = { data, history };
            settled.length = 0;
            console.info('SQLite gameplay', action?.command.kind ?? 'open/recover', result.status, revision,
                'ack ms', Math.round(reconciled - started), 'ready ms', Math.round(performance.now() - started),
                'pending', queue.length);
            return { status: result.status, commandId };
        } catch (error) {
            console.info('SQLite unavailable', String(error));
            publish('locked');
            return { status: 'stop' };
        }
    }

    // One coherent restoration after a run of light commits. Settled scoring never changes archives.
    async function catchUp() {
        const c = runtime!.coordinator;
        try {
            if (!await c.refresh(true)) throw Error('Restoration superseded');
            if (c.isBlocked()) throw Error('Receipt or restoration pending');
            const { coherent, revision } = c.publication();
            if (!coherent || !('activePractice' in coherent) || coherent.revision !== revision) throw Error('Incomplete projection');
            committed = { data: coherent, history: committed!.history };
            settled.length = 0;
            return true;
        } catch (error) {
            console.info('SQLite unavailable', String(error));
            publish('locked');
            return false;
        }
    }

    // Open, recover or explicitly retry. Never replays an uncertain command.
    async function recover(enroll = false) {
        if (busy || draining || phase === 'ready' || phase === 'saving' || (enroll && phase !== 'fresh')) return false;
        busy = true;
        const previous = phase;
        if (retryBatch || rejectedPrefix) {
            busy = false;
            return false;
        }
        failure = undefined;
        publish('recovering');
        const outcome = await execute(undefined, enroll, previous);
        busy = false;
        if (outcome.status === 'stop' || !committed) {
            settleIdle();
            return false;
        }
        // Settle the dispatched intent only by its exact durable acknowledgement. An unchanged
        // revision with an empty journal proves noncommit. Anything else stays locked.
        if (inflight) {
            const { items, command, expectedRevision } = inflight;
            let proven = false;
            if (committed.data.revision === expectedRevision + 1) {
                // A lost response: settle only on the exact durable acknowledgement.
                const saved = await runtime!.coordinator.acknowledged(command).catch(() => null);
                proven = !!saved && saved !== 'conflict' && saved.commandId === command.command.commandId
                    && saved.committedRevision === expectedRevision + 1;
            }
            if (proven) {
                queueRevision = expectedRevision + 1;
                inflight = undefined;
                queue.splice(0, items.length);
                items.forEach(item => item.resolve(true));
            } else if (outcome.status === 'idle' && committed.data.revision === expectedRevision) {
                retryBatch = inflight;
                inflight = undefined;
                items.forEach(item => { item.dispatched = false; });
                recompute();
                lock('Nothing was saved for this operation. Retry it and the queued work, or discard all unsaved work.');
                return false;
            } else {
                recompute();
                lock('Saved gameplay advanced unexpectedly while input was pending.');
                return false;
            }
        }
        if (queue.length && committed.data.revision !== queueRevision) {
            rejectedPrefix = true;
            recompute();
            lock('The saved game changed. Queued input cannot be applied safely.');
            return false;
        }
        displayedSnapshots = new WeakSet();
        if (!recompute()) {
            rejectedPrefix = true;
            lock('Queued work no longer matches saved gameplay. Discard it to return to the saved game.');
            return false;
        }
        publish('ready');
        void drain();
        settleIdle();
        return outcome.status === 'committed';
    }

    function promotePause() {
        if (!deferredPause || held() || phase !== 'ready') return;
        const sessionId = deferredPause;
        deferredPause = undefined;
        const session = view?.working.practice.current;
        if (session?.id === sessionId && session.status === 'active') {
            snapshot().actions.changePractice({ type: 'pause', sessionId });
        }
    }

    // Explicit retry uses the original batch, even if more darts arrived during submission.
    async function drain(retry?: typeof inflight) {
        if (draining || busy || !runtime) return;
        draining = true;
        try {
            promotePause();
            while (phase === 'ready' && queue.length && committed) {
                const items = retry?.items ?? group();
                if (items === 'wait') break;
                const light = items.every(item => !item.blocking);
                // Boundary and lifecycle commands always build from a coherent restoration.
                if (!light && settled.length && !await catchUp()) break;
                const saved = savedState();
                let command: GameCommand | undefined;
                try {
                    if (saved.revision === queueRevision) {
                        command = retry?.command ?? buildGroup(items, saved, runtime.coordinator.prepare);
                    }
                    retry = undefined;
                }
                catch { command = undefined; }
                if (!command) {
                    rejectedPrefix = true;
                    lock('An unsaved input no longer matches the saved game.');
                    break;
                }
                items.forEach(item => { item.dispatched = true; });
                inflight = { items, command, expectedRevision: saved.revision };
                const outcome = await execute(command, false, 'ready', light);
                if (outcome.status === 'committed') {
                    if (outcome.commandId !== command.command.commandId) {
                        lock('Unexpected acknowledgement. Check the saved game again.');
                        break;
                    }
                    queueRevision = saved.revision + 1;
                    inflight = undefined;
                    queue.splice(0, items.length);
                    if (outcome.light) settled.push(...items);
                    const boundary = items.find(item => item.blocking && item.x01)?.x01;
                    if (boundary) {
                        const match = committed.history.matches.find(m => m.id === boundary.matchId);
                        const ticket = checkoutOf(match);
                        if (ticket?.visitId === boundary.meta.visitId) checkout = ticket;
                    }
                    recompute();
                    items.forEach(item => item.resolve(true));
                    promotePause();
                    notify();
                    continue;
                }
                if (outcome.status === 'rejected' || outcome.status === 'idle') {
                    inflight = undefined;
                    // Keep the rejected prefix together with every dependent observation.
                    rejectedPrefix = queue.length > items.length || items[0].kind === 'pause';
                    if (!rejectedPrefix) queue.splice(0, items.length);
                    items.forEach(item => { item.dispatched = false; item.resolve(false); });
                    recompute();
                    lock(rejectedPrefix
                        ? 'An operation was rejected. It and any later work are unsaved. Discard them to return to the saved game.'
                        : 'The saved game rejected the last operation. It was not saved.');
                } else {
                    recompute();
                    notify();
                }
                break;
            }
            if (phase === 'ready' && settled.length && !inflight && await catchUp()) {
                recompute();
                notify();
            }
        } finally {
            draining = false;
            if (phase === 'ready' && queue.length && !timer && !inflight) queueMicrotask(() => { void drain(); });
            if (deferredInvalidation && !queue.length && runtime) {
                deferredInvalidation = false;
                for (const domain of ['player', 'classic', 'standard-practice', 'x01'] as const) runtime.coordinator.invalidateInput(domain);
            }
            settleIdle();
        }
    }

    // The next durable operation. Darts of an unfinished X01 visit wait until the visit is
    // completed, other work follows them, a flush is requested or the checkpoint delay elapses.
    function group(): Intent[] | 'wait' {
        const head = queue[0];
        const key = head.x01?.dart && head.x01.visit;
        if (!key) return [head];
        const run = [head];
        while (run.length < 3 && queue[run.length]?.x01?.dart && queue[run.length].x01!.visit === key) run.push(queue[run.length]);
        const after = queue[run.length];
        if (after?.x01 && !after.x01.dart && after.x01.visit === key) return [...run, after];
        if (run[run.length - 1].x01!.completes || after || forceDrafts) return run;
        const wait = CHECKPOINT_MS - (Date.now() - lastDraftAt);
        if (wait <= 0) return run;
        if (!timer) {
            timer = setTimeout(() => { timer = undefined; void drain(); }, wait);
            (timer as { unref?(): void }).unref?.();
        }
        return 'wait';
    }

    function buildGroup(items: Intent[], saved: ApplicationRestoration, prepare: Prepare): GameCommand | undefined {
        if (items.length === 1) return items[0].build(saved, prepare);
        const first = items[0].x01!;
        const last = items[items.length - 1];
        const context = saved.activeX01?.context;
        if (!context || context.matchId !== first.matchId || context.legId !== first.legId || context.playerId !== first.playerId) return;
        const darts = items.flatMap(item => item.x01?.dart ? [item.x01.dart] : []);
        const finish = last.x01!.dart ? null : last.kind as 'end-visit' | 'confirm-visit';
        return prepare('x01', saved.revision, () => ({ kind: 'record-visit', context, darts, finish, metadata: last.x01!.meta }));
    }

    // Latest committed contexts. After light commits the domain snapshots are newer than `committed`.
    function savedState(): ApplicationRestoration {
        const data = committed!.data;
        if (!settled.length) return data;
        const { revision, domains } = runtime!.coordinator.publication();
        const newer = <T extends { revision: number }>(snap?: T) => snap && snap.revision > data.revision ? snap : undefined;
        const x = newer(domains.x01), k = newer(domains.classic), p = newer(domains['standard-practice']);
        return { ...data, revision,
            activeX01: !x ? data.activeX01 : x.active && data.activeX01
                ? { ...data.activeX01, context: x.active.context, draft: x.active.draft } : null,
            classic: k ? k.workspace : data.classic,
            activePractice: p ? { ...data.activePractice, workspace: p.workspace } : data.activePractice };
    }

    function enqueue(intent: Omit<Intent, 'resolve' | 'settled'>): Intent | undefined {
        if (phase !== 'ready' || held()) return;
        let resolve!: (saved: boolean) => void;
        const done = new Promise<boolean>(fn => { resolve = fn; });
        const item = { ...intent, resolve, settled: done };
        if (intent.domain === 'x01' && view?.working.x01?.currentLegState) {
            const { currentPlayerId, turnStartRemaining, turnDarts, visits } = view.working.x01.currentLegState;
            const visit = visits.length;
            item.matches = working => {
                const leg = working.x01?.currentLegState;
                return leg?.currentPlayerId === currentPlayerId && leg.visits.length === visit
                    && leg.turnStartRemaining === turnStartRemaining && same(leg.turnDarts, turnDarts);
            };
        }
        if (['undo', 'undo-visit', 'undo-dart', 'clear-visit', 'reopen-visit', 'pause', 'resume'].includes(intent.kind)) {
            displayedSnapshots = new WeakSet();
        }
        const started = performance.now();
        if (!queue.length) queueRevision = savedState().revision;
        checkout = undefined;
        queue.push(item);
        if (intent.x01?.dart) lastDraftAt = Date.now();
        recompute();
        notify();
        if (typeof __DEV__ !== 'undefined' && __DEV__) console.info('SQLite input', intent.kind, 'local ms', (performance.now() - started).toFixed(1), 'pending', queue.length);
        void drain();
        return item;
    }

    /** Remove the last undispatched intent when it matches. Local Undo is immediate. */
    function popLocal(match: (item: Intent) => boolean) {
        const last = queue[queue.length - 1];
        if (!last || last.dispatched || last.blocking || !match(last)) return false;
        displayedSnapshots = new WeakSet();
        queue.pop();
        last.resolve(false);
        recompute();
        notify();
        return true;
    }

    // With a single writer, unchanged archives can be retained across draft darts.
    async function histories(data: ApplicationRestoration, action?: GameCommand): Promise<ApplicationHistory> {
        const c = runtime!.coordinator;
        const old = committed;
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
            // A checkout or its reversal changes only this match's archived legs.
            if (old && domain === 'x01' && action?.domain === 'x01' && data.revision === old.data.revision + 1
                && (action.command.kind === 'undo-checkout' || 'metadata' in action.command)) {
                const id = action.command.kind === 'undo-checkout' ? action.command.matchId : action.command.context.matchId;
                if (!await c.loadHistory({ domain, id })) throw Error('Match read superseded');
                const page = c.publication().histories.x01;
                if (page?.domain !== 'x01' || page.revision !== data.revision || page.rows[0]?.id !== id
                    || !old.history.matches.some(match => match.id === id)) throw Error('Inconsistent match');
                result.matches = old.history.matches.map(match => match.id === id ? page.rows[0] : match);
                continue;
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

    function base(data: ApplicationRestoration, history: ApplicationHistory): Working {
        const active = data.activeX01;
        const standard = data.activePractice;
        return {
            x01: active ? { matches: [], currentMatch: active.match, currentLegState: active.leg,
                currentLegId: active.context.legId, currentLegWins: active.legWinsByPlayer } : undefined,
            classic: data.classic,
            practice: { version: standard.version, current: standard.current, reviewSessionId: standard.review?.id,
                history: history.practiceSessions },
        };
    }

    // Keep object identities when a commit catches up with the displayed projection.
    // Screens use them to detect stale gestures and to key landing markers.
    function stabilize(next: Working, prior?: Working): Working {
        if (!prior) return next;
        let x01 = next.x01;
        const old = prior.x01;
        if (x01 && old && x01.currentLegId === old.currentLegId) {
            let leg = x01.currentLegState;
            const oldLeg = old.currentLegState;
            if (leg && oldLeg) {
                if (same(leg, oldLeg)) leg = oldLeg;
                else if (leg.currentPlayerId === oldLeg.currentPlayerId && leg.visits.length === oldLeg.visits.length) {
                    leg = { ...leg, turnDarts: leg.turnDarts.map((dart, i) => same(dart, oldLeg.turnDarts[i]) ? oldLeg.turnDarts[i] : dart) };
                }
            }
            x01 = { ...x01, currentLegState: leg,
                currentMatch: same(x01.currentMatch, old.currentMatch) ? old.currentMatch : x01.currentMatch,
                currentLegWins: same(x01.currentLegWins, old.currentLegWins) ? old.currentLegWins : x01.currentLegWins };
        }
        const classic = same(next.classic, prior.classic) ? prior.classic : next.classic;
        const current = same(next.practice.current, prior.practice.current) ? prior.practice.current : next.practice.current;
        const p = prior.practice;
        const practice = p.current === current && p.version === next.practice.version && p.history === next.practice.history
            && p.reviewSessionId === next.practice.reviewSessionId ? p : { ...next.practice, current };
        return { x01, classic, practice };
    }

    function recompute() {
        if (!committed) return;
        let working = base(committed.data, committed.history);
        let broken = false;
        const pending = rejectedPrefix || retryBatch ? [] : queue;
        for (const item of [...settled, ...pending]) {
            if (item.matches && !item.matches(working)) { broken = true; break; }
            const next = item.apply?.(working);
            // Only a blocking boundary may end the replay; it holds all later input.
            if (!next) { broken = !!item.apply; break; }
            working = next;
        }
        const next = stabilize(working, view?.working);
        // Never expose a previously retired snapshot again, even if Undo returns the
        // original committed object. A navigation or correction retires all old gestures.
        const leg = next.x01?.currentLegState;
        if (leg && (leg !== view?.working.x01?.currentLegState || !displayedSnapshots.has(leg))) {
            const shown = { ...leg };
            displayedSnapshots.add(shown);
            next.x01 = { ...next.x01!, currentLegState: shown };
        }
        const session = next.practice.current;
        if (session && (session !== view?.working.practice.current || !displayedSnapshots.has(session))) {
            const shown = { ...session };
            displayedSnapshots.add(shown);
            next.practice = { ...next.practice, current: shown };
        }
        view = project(committed.data, committed.history, next);
        stableActions(view);
        if (broken && phase === 'ready') {
            rejectedPrefix = true;
            lock('Unsaved input could not be applied to the saved game.');
        }
        return !broken;
    }
    function stableActions(next: ReturnType<typeof project>) {
        const target = next.actions as unknown as Record<string, (...args: never[]) => unknown>;
        if (!actionProxy || actionProxy.epoch !== epoch) {
            const proxy = { epoch, target, actions: {} as Record<string, unknown> };
            for (const name of Object.keys(target)) proxy.actions[name] = (...args: never[]) => proxy.target[name](...args);
            actionProxy = proxy;
        } else actionProxy.target = target;
        next.screen = { ...next.state, ...actionProxy.actions } as typeof next.screen;
    }

    function project(data: ApplicationRestoration, history: ApplicationHistory, w: Working) {
        const c = runtime!.coordinator;
        const screenEpoch = epoch;
        const current = () => screenEpoch === epoch && phase === 'ready';
        const live = () => current() && !held();
        const { revision, activePractice: standard } = data;
        const x = w.x01;
        const classic = w.classic;
        const practice: PracticeData = w.practice;
        const state = {
            checkout, players: data.players, matches: history.matches, currentMatch: x?.currentMatch, currentLegState: x?.currentLegState,
            currentLegId: x?.currentLegId, currentLegWins: x?.currentLegWins ?? {},
            aroundTheClockPlayerIds: classic?.playerIds ?? [], aroundTheClockStartedAt: classic?.createdAt,
            aroundTheClockStatesByPlayer: classic?.statesByPlayer ?? {}, aroundTheClockCurrentPlayerIndex: classic?.playerIndex ?? 0,
            aroundTheClockDartInTurn: classic?.context.dartSlot ?? 0, aroundTheClockWinnerPlayerId: classic?.winnerPlayerId,
            aroundTheClockUndoStack: { length: classic?.undoDepth ?? 0 }, aroundTheClockSessions: history.classicSessions, practice,
        };

        // Non-gameplay and boundary commands are prepared at dispatch and block input until acknowledged.
        function send(domain: CommandDomain, kind: string, build: (data: ApplicationRestoration, prepare: Prepare) => GameCommand | undefined) {
            if (!live()) return Promise.resolve(false);
            return enqueue({ domain, kind, blocking: true, build })?.settled ?? Promise.resolve(false);
        }
        // A displayed context is current. A fresh physical gesture captured from an earlier
        // snapshot of the same visit (tap before the previous dart rendered) is also admitted.
        // A retained context without a fresh gesture, or one from another visit or player, is stale.
        const x01Current = (input: X01InputContext) => {
            const latest = view?.working?.x01 ?? w.x01;
            const leg = latest?.currentLegState;
            if (!live() || !leg || input.matchId !== latest.currentMatch?.id || input.legId !== latest.currentLegId
                || input.playerId !== leg.currentPlayerId || (input.gesture && used.has(input.gesture))) return;
            const shown = input.legSnapshot;
            if (!displayedSnapshots.has(shown)) return;
            if (shown !== leg && (!input.gesture || shown.currentPlayerId !== leg.currentPlayerId
                || shown.visits.length !== leg.visits.length || shown.turnStartRemaining !== leg.turnStartRemaining)) return;
            if (input.gesture) used.add(input.gesture);
            return latest;
        };
        const x01Command = (data: ApplicationRestoration, matchId: string, legId: string, playerId: string) => {
            const context = data.activeX01?.context;
            return context && context.matchId === matchId && context.legId === legId && context.playerId === playerId ? context : undefined;
        };
        function committedOutcome(legId: string, matchId: string): X01OperationResult {
            const next = snapshot().state;
            const matchFinished = !next.currentMatch;
            return { state: next as unknown as X01ApplicationState, matchFinished, matchId,
                outcome: matchFinished ? 'match-completed' : next.currentLegId !== legId ? 'leg-completed'
                    : next.currentLegState?.turnDarts.length ? 'dart-recorded' : 'visit-completed' };
        }

        function score(input: X01InputContext, kind: 'record-dart' | 'confirm-visit' | 'end-visit', dart?: DetailedDartInput)
            : X01OperationResult | Promise<X01OperationResult | undefined> {
            const current = x01Current(input);
            if (!current || !data.activeX01) return Promise.resolve(undefined);
            const policy = resolveVisitCompletionPolicy(current.currentMatch?.visitCompletionPolicy);
            if (kind !== 'record-dart' && (kind === 'confirm-visit') !== (policy === 'manual')) return Promise.resolve(undefined);
            const { matchId, legId, playerId } = input;
            // IDs and the event timestamp are fixed when the dart is entered.
            const template = c.prepare('x01', revision, meta => kind === 'record-dart'
                ? { kind, context: data.activeX01!.context, input: dart!, metadata: metadata(meta) }
                : { kind, context: data.activeX01!.context, metadata: metadata(meta) });
            const meta = (template.command as { metadata: ReturnType<typeof metadata> }).metadata;
            const step = (state: X01ApplicationState) => kind === 'record-dart'
                ? recordX01Dart(state, legId, dart!, meta) : endX01Turn(state, legId, meta);
            const result = step(current);
            if (result.outcome !== 'dart-recorded' && result.outcome !== 'visit-completed'
                && result.outcome !== 'leg-completed' && result.outcome !== 'match-completed') return Promise.resolve(undefined);
            // Leg and match results wait for durable acknowledgement. Visit completion and
            // Manual confirmation advance the working projection while saving in order.
            const boundary = result.outcome === 'leg-completed' || result.outcome === 'match-completed';
            const leg = current.currentLegState!;
            const item = enqueue({
                domain: 'x01', kind, blocking: boundary, visitStart: leg.turnDarts.length === 0,
                x01: { dart, meta, visit: legId + ':' + leg.visits.length, matchId, legId, playerId,
                    completes: kind !== 'record-dart' || result.outcome !== 'dart-recorded' },
                apply: boundary ? undefined : working => {
                    const leg = working.x01?.currentLegState;
                    if (!working.x01 || leg?.currentPlayerId !== playerId || working.x01.currentLegId !== legId) return;
                    const next = step(working.x01);
                    return next.outcome === 'dart-recorded' || next.outcome === 'visit-completed' ? { ...working, x01: next.state } : undefined;
                },
                build(saved) {
                    const context = x01Command(saved, matchId, legId, playerId);
                    return context && { domain: 'x01', command: { ...template.command, expectedRevision: saved.revision, context } };
                },
            });
            if (!item) return Promise.resolve(undefined);
            if (boundary) return item.settled.then(ok => ok ? committedOutcome(legId, matchId) : undefined);
            return { state: snapshot().state as unknown as X01ApplicationState, outcome: result.outcome, matchFinished: false, matchId };
        }

        function undoX01(input: X01InputContext, whole: boolean) {
            const current = x01Current(input);
            if (!current || !data.activeX01) return false;
            const scoring = (item: Intent) => item.domain === 'x01' && item.kind === 'record-dart';
            if (!whole) {
                if (popLocal(scoring)) return true;
            } else {
                let popped = false;
                while (queue.length) {
                    const last = queue[queue.length - 1];
                    if (!popLocal(scoring)) break;
                    popped = true;
                    if (last.visitStart) break;
                }
                if (popped && !snapshot().working.x01?.currentLegState?.turnDarts.length) return true;
            }
            const now = snapshot().working.x01;
            const leg = now?.currentLegState;
            if (!now || !leg) return true;
            const { matchId, legId } = input;
            const playerId = leg.currentPlayerId;
            const policy = resolveVisitCompletionPolicy(now.currentMatch?.visitCompletionPolicy);
            const correct = (kind: 'undo-dart' | 'clear-visit' | 'reopen-visit', blocking: boolean, actor: string) => enqueue({
                domain: 'x01', kind, blocking,
                apply: blocking ? undefined : working => {
                    const l = working.x01?.currentLegState;
                    if (!working.x01 || !l?.turnDarts.length || l.currentPlayerId !== actor) return;
                    let next = undoLastDart({ ...l });
                    if (kind === 'clear-visit') while (next.turnDarts.length) next = undoLastDart(next);
                    return { ...working, x01: { ...working.x01, currentLegState: next } };
                },
                build(saved, prepare) {
                    const active = saved.activeX01;
                    const context = active && active.context.matchId === matchId && active.context.legId === legId ? active.context : undefined;
                    if (!context || (kind !== 'reopen-visit' && kind !== 'clear-visit' && !active!.draft.length)) return;
                    const corrected = kind === 'clear-visit' && !active!.draft.length ? 'clear-visit' : kind;
                    return prepare('x01', saved.revision, () => ({ kind: corrected, context }));
                },
            });
            if (leg.turnDarts.length) return !!correct(whole ? 'clear-visit' : 'undo-dart', false, playerId);
            if (!leg.visits.length) return false;
            // Reopening a committed visit needs the stored visit evidence. Automatic Undo then
            // also removes its final dart so one Undo leaves an editable visit.
            if (whole) return !!correct('clear-visit', true, playerId);
            const last = leg.visits[leg.visits.length - 1];
            const actor = last.playerId;
            if (policy === 'automatic' && (last.isBust || last.scores.length >= 3)) {
                // Atomic repository correction: reopen plus remove final dart cannot strand halfway.
                const atomic = enqueue({ domain: 'x01', kind: 'undo-visit', blocking: true,
                    build(saved, prepare) {
                        const active = saved.activeX01;
                        if (!active || active.context.matchId !== matchId || active.context.legId !== legId) return;
                        return prepare('x01', saved.revision, () => ({ kind: 'undo-visit', context: active.context }));
                    } });
                return !!atomic;
            }
            return !!correct('reopen-visit', true, actor);
        }

        function classicDart(hit: boolean) {
            // Hit and Miss carry no gesture context: like the legacy store they apply to the
            // latest displayed turn, even when the screen has not re-rendered between taps.
            const latest = view?.working ?? w;
            const k = latest.classic;
            if (!live() || !k || k.completedSessionId) return Promise.resolve(false);
            const expected = { ...k.context };
            const template = c.prepare('classic', revision, ({ id, now }) => ({ kind: 'dart', context: k.context, hit, historyId: id(), now }));
            const step = (working: Working): Working | undefined => {
                const ws = working.classic;
                if (!ws || ws.completedSessionId || ws.context.workspaceId !== expected.workspaceId
                    || ws.context.playerId !== expected.playerId || ws.context.dartSlot !== expected.dartSlot) return;
                const player = applyAroundTheClockDart(ws.statesByPlayer[ws.context.playerId], hit);
                if (player.isFinished) return;
                const turn = advanceClassicTurn(ws.playerIndex, ws.context.dartSlot, ws.playerIds.length);
                return { ...working, classic: { ...ws, playerIndex: turn.playerIndex,
                    statesByPlayer: { ...ws.statesByPlayer, [ws.context.playerId]: player },
                    undoDepth: Math.min(undoLimit, ws.undoDepth + 1),
                    context: { ...ws.context, playerId: ws.playerIds[turn.playerIndex], dartSlot: turn.dartSlot } } };
            };
            const boundary = !step(latest);
            const item = enqueue({ domain: 'classic', kind: 'dart', blocking: boundary, apply: boundary ? undefined : step,
                build(saved) {
                    const context = saved.classic?.context;
                    if (!context || context.workspaceId !== expected.workspaceId || context.playerId !== expected.playerId
                        || context.dartSlot !== expected.dartSlot) return;
                    return { domain: 'classic', command: { ...template.command, expectedRevision: saved.revision, context } } as GameCommand;
                } });
            return item ? (boundary ? item.settled : Promise.resolve(true)) : Promise.resolve(false);
        }

        const practiceToken = (saved: ApplicationRestoration, sessionId: string) => {
            const token = saved.activePractice.workspace?.token;
            return token?.sessionId === sessionId ? token : undefined;
        };

        const actions = {
            dismissCheckout(ticket: Checkout) {
                if (ticket !== checkout || !live()) return;
                checkout = undefined;
                recompute();
                notify();
            },
            undoCheckout(ticket: Checkout) {
                if (!ticket || !live() || ticket !== checkout || queue.length
                    || (ticket.final ? !!x : x?.currentMatch?.id !== ticket.matchId)) return Promise.resolve(false);
                const expected = { ...ticket };
                return send('x01', 'undo-checkout', (saved, prepare) => saved.revision === revision
                    ? prepare('x01', revision, () => ({ kind: 'undo-checkout', ...expected })) : undefined);
            },
            addPlayer: (name: string, nickname?: string, flag?: string) => send('player', 'create', (saved, prepare) =>
                prepare('player', saved.revision, ({ id, now }) =>
                    ({ kind: 'create', player: { id: id(), createdAt: now, name, nickname, flag, isHidden: false } }))),
            updatePlayer: (playerId: string, changes: Partial<Pick<Player, 'name' | 'nickname' | 'flag'>>) =>
                send('player', 'edit', (saved, prepare) => prepare('player', saved.revision, () => ({ kind: 'edit', playerId, changes }))),
            togglePlayerHidden: (playerId: string) => send('player', 'set-hidden', (saved, prepare) => prepare('player', saved.revision, () =>
                ({ kind: 'set-hidden', playerId, hidden: !saved.players.find(p => p.id === playerId)?.isHidden }))),
            startMatch: (config: X01MatchConfig) => send('x01', 'start-match', (saved, prepare) => prepare('x01', saved.revision, ({ id, now }) =>
                ({ kind: 'start-match', matchId: id(), legId: id(), now, config }))),
            abandonMatch: async () => {
                const matchId = x?.currentMatch?.id;
                if (!matchId) return false;
                const at = new Date().toISOString();
                return send('x01', 'abandon-match', (saved, prepare) => {
                    const context = saved.activeX01?.context;
                    return context?.matchId === matchId ? prepare('x01', saved.revision, () => ({ kind: 'abandon-match', context, now: at })) : undefined;
                });
            },
            deleteMatch: (matchId: string) => send('x01', 'delete-match', (saved, prepare) =>
                prepare('x01', saved.revision, () => ({ kind: 'delete-match', matchId }))),
            recordDetailedDart: (dart: DetailedDartInput, input: X01InputContext) => score(input, 'record-dart', dart),
            endTurn: (legId: string, input: X01InputContext) => legId === x?.currentLegId ? score(input, 'end-visit') : Promise.resolve(undefined),
            confirmX01Visit: async (input: X01InputContext) => score(input, 'confirm-visit'),
            checkX01Confirmation: async () => undefined,
            undoDart: (input: X01InputContext, whole = false) => undoX01(input, whole),
            startAroundTheClock: (playerIds: string[], maxTarget = 20) => send('classic', 'start', (saved, prepare) =>
                prepare('classic', saved.revision, ({ id, now }) => ({ kind: 'start', workspaceId: id(), playerIds, maxTarget, now }))),
            registerAroundTheClockDart: (hit: boolean) => classicDart(hit),
            undoAroundTheClockDart: async () => {
                if (!live() || !classic) return false;
                if (popLocal(item => item.domain === 'classic' && item.kind === 'dart')) return true;
                const workspaceId = classic.context.workspaceId;
                return send('classic', 'undo', (saved, prepare) => saved.classic?.context.workspaceId === workspaceId
                    ? prepare('classic', saved.revision, () => ({ kind: 'undo', context: saved.classic!.context })) : undefined);
            },
            resetAroundTheClock: async () => {
                if (!classic) return false;
                const workspaceId = classic.context.workspaceId;
                return send('classic', 'reset', (saved, prepare) => saved.classic?.context.workspaceId === workspaceId
                    ? prepare('classic', saved.revision, () => ({ kind: 'reset', context: saved.classic!.context })) : undefined);
            },
            changePractice(command: PracticeCommand): boolean | Promise<boolean> {
                // Leaving the screen must always be able to queue its pause.
                if (!(command.type === 'pause' ? current() : live())) return Promise.resolve(false);
                const session = practice.current;
                if (command.type === 'start') {
                    if (command.replaceId !== session?.id || practice.reviewSessionId) return Promise.resolve(false);
                    const { playerIds, replaceId } = command;
                    return send('standard-practice', 'start', (saved, prepare) => {
                        const token = saved.activePractice.workspace?.token;
                        if (replaceId !== saved.activePractice.current?.id) return;
                        return prepare('standard-practice', saved.revision, ({ id, now }) =>
                            ({ kind: 'start', sessionId: id(), now, playerIds, replace: token }));
                    });
                }
                const { sessionId } = command;
                const kind = command.type;
                if (kind === 'undo' && popLocal(item => item.domain === 'standard-practice' && item.kind === 'record'
                    && practice.current?.id === sessionId)) return true;
                if (kind === 'pause') {
                    if (deferredPause || queue.some(item => item.kind === 'pause')) return false;
                    if (held() && session?.id === sessionId && session.status === 'active') {
                        deferredPause = sessionId;
                        return true;
                    }
                }
                if (kind === 'pause' || kind === 'resume' || kind === 'undo') {
                    const apply = (working: Working) => {
                        const next = changePractice(working.practice, command, { id: sessionId, now: '' });
                        return next && { ...working, practice: next };
                    };
                    const working = view?.working ?? w;
                    if (!apply(working)) return Promise.resolve(false);
                    const item = enqueue({ domain: 'standard-practice', kind, blocking: kind === 'pause', apply,
                        build: (saved, prepare) => {
                            const token = practiceToken(saved, sessionId);
                            return token && prepare('standard-practice', saved.revision, () => ({ kind, context: token }));
                        } });
                    return !!item;
                }
                const valid = kind === 'abandon' ? session?.id === sessionId : practice.reviewSessionId === sessionId;
                if (!valid) return Promise.resolve(false);
                const at = new Date().toISOString();
                return send('standard-practice', kind, (saved, prepare) => {
                    const token = practiceToken(saved, sessionId);
                    return token && prepare('standard-practice', saved.revision, () => kind === 'abandon'
                        ? { kind, context: token, now: at } : { kind, context: token });
                });
            },
            recordPracticeAttempt({ displayed, turn: shown, gesture }: PracticeInputContext, input: PracticeObservation) {
                const working = view?.working ?? w;
                const session = working.practice.current;
                if (!live() || !session || (gesture && used.has(gesture))) return Promise.resolve(undefined);
                const authoritative = capturePracticeInput(session);
                if (!authoritative) return Promise.resolve(undefined);
                if (!displayedSnapshots.has(displayed) || displayed.id !== session.id) return Promise.resolve(undefined);
                if (gesture) used.add(gesture);
                if (displayed !== session) {
                    // Attempts, not player rotation, identify a three-dart turn even in solo play.
                    if (!gesture || shown.playerId !== authoritative.turn.playerId
                        || Math.floor(displayed.attempts.length / 3) !== Math.floor(session.attempts.length / 3)) {
                        return Promise.resolve(undefined);
                    }
                    if (input.kind === 'dart' && shown.target.segment !== authoritative.turn.target.segment) {
                        feedback?.('Target changed. Dart not recorded. Check the current target and enter it again.');
                        return Promise.resolve(undefined);
                    }
                } else if (!sameTurn(authoritative.turn, shown)) return Promise.resolve(undefined);
                const turn = authoritative.turn;
                const at = new Date().toISOString();
                const result = recordPracticeAttempt(working.practice, authoritative, input, at);
                if (!result) return Promise.resolve(undefined);
                const sessionId = session.id;
                const template = c.prepare('standard-practice', revision, ({ now }) =>
                    ({ kind: 'record', context: standard.workspace?.input ?? { ...turn, sessionId, inputRevision: 1 }, input, now: at || now }));
                const item = enqueue({ domain: 'standard-practice', kind: 'record', blocking: result.completed,
                    apply: result.completed ? undefined : working => {
                        const session = working.practice.current;
                        const ctx = session?.id === sessionId ? capturePracticeInput(session) : undefined;
                        if (!ctx || session?.nextOrdinal !== result.attempt.ordinal || !sameTurn(ctx.turn, turn)) return;
                        const next = recordPracticeAttempt(working.practice, ctx, input, at);
                        return next && !next.completed ? { ...working, practice: next.next } : undefined;
                    },
                    build(saved) {
                        const target = saved.activePractice.workspace?.input;
                        if (saved.activePractice.workspace?.session.nextOrdinal !== result.attempt.ordinal
                            || !target || target.sessionId !== sessionId || !sameTurn(target, turn)) return;
                        return { domain: 'standard-practice', command: { ...template.command, expectedRevision: saved.revision, context: target } } as GameCommand;
                    } });
                if (!item) return Promise.resolve(undefined);
                if (!result.completed) return { attempt: result.attempt };
                return item.settled.then(ok => {
                    if (!ok) return undefined;
                    const next = snapshot().data.activePractice;
                    const attempts = (next.current ?? next.review)?.attempts;
                    const attempt = attempts?.[attempts.length - 1];
                    return attempt && { attempt };
                });
            },
            retryPracticeSave: () => undefined,
        };
        return { data, history, working: w, state, actions, screen: { ...state, ...actions } };
    }

    return {
        start: () => recover(), initialize: () => recover(true),
        phase: (): Phase => phase === 'ready' && held() ? 'saving' : phase,
        /** Bounded queue is full. Input is refused and the badge says so. */
        full: () => phase === 'ready' && operations() >= MAX_PENDING,
        screen: () => snapshot().screen,
        /** Unacknowledged input count. Displayed so pending work is never mistaken for saved work. */
        pending: () => operations(),
        failure: () => failure,
        canRetry: () => !!retryBatch,
        canDiscard: () => phase === 'locked' && !inflight && queue.length > 0,
        retryUnsaved() {
            if (!retryBatch || phase !== 'locked' || draining || busy) return false;
            const batch = retryBatch;
            retryBatch = undefined;
            failure = undefined;
            recompute();
            publish('ready');
            void drain(batch);
            return true;
        },
        subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
        /** Resolves when every accepted input is acknowledged, or the writer stopped. */
        flush(): Promise<void> {
            return new Promise(resolve => {
                idleWaiters.push(resolve);
                forceDrafts = true;
                void drain();
                settleIdle();
            });
        },
        /** Explicit user decision only. Never invoked automatically. */
        discardUnsaved() {
            if (phase === 'ready' || draining || busy || queue.length === 0) return false;
            if (inflight) return false;
            retryBatch = undefined;
            rejectedPrefix = false;
            queue.splice(0).forEach(item => item.resolve(false));
            recompute();
            notify();
            return true;
        },
        invalidate() {
            if (!runtime || !view) return;
            epoch++;
            displayedSnapshots = new WeakSet();
            // Navigation checkpoints an unfinished visit immediately.
            if (queue.length) { forceDrafts = true; void drain(); }
            if (queue.length || draining) deferredInvalidation = true;
            else for (const domain of ['player', 'classic', 'standard-practice', 'x01'] as const) runtime.coordinator.invalidateInput(domain);
            recompute();
            notify();
        },
    };
}
