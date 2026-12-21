
import type { ApplicationRestoration, HistoryRead, HistoryRequest, OperationalRead } from '../database/applicationReads';
import type { CommandFailure } from '../database/repositories/commandProtocol';
import type { PlayerSnapshot } from '../database/repositories/playerRepository';
import type { X01Snapshot } from '../database/repositories/x01Repository';
import type { ClassicSnapshot } from '../database/repositories/classicRepository';
import type { StandardPracticeSnapshot } from '../database/repositories/standardPracticeRepository';
import { commandBytes, readCommand, readSlot, slotBytes,
    type Acknowledgement, type CommandDomain, type CommandMap, type GameCommand, type PendingCommandStorage } from './pendingCommand';

interface DomainSnapshots {
    player: PlayerSnapshot;
    x01: X01Snapshot;
    classic: ClassicSnapshot;
    'standard-practice': StandardPracticeSnapshot;
}
type DomainSnapshot = DomainSnapshots[CommandDomain];

export type RepositoryOutcome =
    | { status: 'committed'; committedRevision: number; snapshot?: DomainSnapshot }
    | { status: 'retryable'; revision: number; cause?: unknown }
    | { status: 'stale'; revision: number }
    | { status: 'rejected'; reason: string }
    | { status: 'conflict' }
    | CommandFailure;

export interface PersistencePorts {
    /** Returns a known domain rejection, or throws before any I/O for invalid input. */
    validate(input: GameCommand): string | undefined;
    execute(input: GameCommand): Promise<RepositoryOutcome>;
    recover(input: GameCommand, sealed?: boolean): Promise<RepositoryOutcome>;
    readonly authorityEpoch?: string;
    readOperational(): Promise<OperationalRead>;
    restore(): Promise<ApplicationRestoration>;
    readHistory(request: HistoryRequest): Promise<HistoryRead>;
}

type Terminal = Extract<RepositoryOutcome, { status: 'committed' }>;
export type CoordinatorResult =
    | Exclude<RepositoryOutcome, Terminal>
    | { status: 'idle' | 'blocked' }
    | { status: 'committed'; acknowledgement: Acknowledgement; firstAcknowledgement: boolean; cleanupPending: boolean };

export type InputLease = Readonly<{ domain: CommandDomain }>;
export type CommandBody<T> = T extends { commandId: string; expectedRevision: number }
    ? Omit<T, 'commandId' | 'expectedRevision'> : never;

export interface Publication {
    /** Highest observed revision. Individual slices can still be older. */
    revision: number;
    coherent?: OperationalRead | ApplicationRestoration;
    domains: Partial<DomainSnapshots>;
    histories: Partial<Record<HistoryRequest['domain'], HistoryRead>>;
}

const inputKinds: Partial<Record<CommandDomain, readonly string[]>> = {
    x01: ['record-dart', 'end-visit', 'confirm-visit', 'undo-dart', 'reopen-visit', 'clear-visit', 'undo-visit', 'record-visit', 'undo-checkout'],
    classic: ['dart', 'undo'],
    'standard-practice': ['record', 'undo', 'undo-winning'],
};

function acknowledgementFor(input: GameCommand, committedRevision: number): Acknowledgement {
    const { authorityEpoch, commandId } = input.command;
    return { commandId, domain: input.domain, committedRevision,
        ...(authorityEpoch === undefined ? {} : { authorityEpoch }) };
}

function validRevision(revision: number) { return Number.isSafeInteger(revision) && revision >= 0; }

export function createPersistenceCoordinator(ports: PersistencePorts, journal: PendingCommandStorage,
    metadata: { id(): string; now(): string }) {
    let queue: Promise<unknown> = Promise.resolve();
    let locked = true;
    let needsRestoration = true;
    let disposed = false;
    let fence = 0;
    let slot: string | null = null;
    let safeIfAbsent = true;
    let publication: Publication = { revision: -1, domains: {}, histories: {} };
    const leases = new Map<CommandDomain, InputLease>();
    const inputRevisions = new Map<CommandDomain, number | null>();
    let undispatched: { entry: string; input: GameCommand; lease?: InputLease } | undefined;
    let refreshTicket: object | undefined;
    const historyTickets = new Map<HistoryRequest['domain'], object>();

    function enqueue<T>(task: () => Promise<T>): Promise<T> {
        const promise = queue.then(task);
        queue = promise.catch(() => undefined);
        return promise;
    }
    function block() {
        if (!locked) fence++;
        locked = true;
    }
    function requireRestoration() {
        if (!needsRestoration) fence++;
        needsRestoration = true;
        leases.clear();
    }
    function isBlocked() { return disposed || locked || needsRestoration; }
    function uncertain(cause: unknown): CoordinatorResult {
        block();
        return { status: 'uncertain', cause };
    }
    function quarantinePending(message: string): CoordinatorResult {
        block();
        requireRestoration();
        return { status: 'quarantined', reason: 'pending', cause: new Error(message) };
    }
    function admit(revision: number) {
        if (!validRevision(revision) || revision < publication.revision) return false;
        if (!disposed && revision > publication.revision) {
            // A higher global revision may have removed an archived record.
            publication = { ...publication, revision, histories: {} };
        }
        return !disposed;
    }
    function observeInputRevision(domain: CommandDomain, inputRevision: number | null) {
        if (inputRevisions.has(domain) && inputRevisions.get(domain) !== inputRevision) leases.delete(domain);
        inputRevisions.set(domain, inputRevision);
    }
    function observeOperational(data: OperationalRead) {
        observeInputRevision('x01', data.x01?.context.inputRevision ?? null);
        observeInputRevision('classic', data.classic?.context.inputRevision ?? null);
        observeInputRevision('standard-practice', data.practice.workspace?.token.inputRevision ?? null);
    }
    function observeDomain(domain: CommandDomain, snapshot: DomainSnapshot) {
        switch (domain) {
            case 'x01': observeInputRevision(domain, (snapshot as X01Snapshot).active?.context.inputRevision ?? null); break;
            case 'classic': observeInputRevision(domain, (snapshot as ClassicSnapshot).workspace?.context.inputRevision ?? null); break;
            case 'standard-practice':
                observeInputRevision(domain, (snapshot as StandardPracticeSnapshot).workspace?.token.inputRevision ?? null);
                break;
        }
    }
    function hasCurrentRestoration() {
        const data = publication.coherent;
        return data && 'activePractice' in data && data.revision === publication.revision;
    }
    async function readProjection(complete: boolean, publish: boolean) {
        if (disposed) return false;
        const ticket = {};
        refreshTicket = ticket;
        let data: OperationalRead | ApplicationRestoration;
        try {
            data = await (complete ? ports.restore() : ports.readOperational());
        } catch (error) {
            if (!disposed && refreshTicket === ticket) requireRestoration();
            throw error;
        }
        if (refreshTicket !== ticket || !admit(data.revision)) return false;
        observeOperational(data);
        if (complete) needsRestoration = false;
        if (!publish) return true;
        const previous = publication.coherent;
        if (!complete && previous?.revision === data.revision && 'activePractice' in previous) return false;
        publication = { ...publication, coherent: data };
        return true;
    }

    async function cleanup(expected: string): Promise<boolean> {
        // Even if this acknowledgement is lost, only a settled command can
        // reach cleanup. An empty slot is safe to observe during recovery.
        safeIfAbsent = true;
        try {
            if (!await journal.compareAndSet(expected, null)) throw new Error('Pending cleanup lost its slot');
            slot = null;
            undispatched = undefined;
            locked = false;
            return true;
        } catch {
            block();
            return false;
        }
    }

    async function settle(input: GameCommand, bytes: string, entry: string, result: RepositoryOutcome): Promise<CoordinatorResult> {
        if (result.status === 'quarantined') {
            block();
            requireRestoration();
            return result;
        }
        if (result.status === 'uncertain') return uncertain(result.cause);
        if (result.status === 'retryable') {
            if (result.revision !== input.command.expectedRevision) return uncertain(new Error('Retry revision does not match the original command'));
            block();
            return result;
        }
        if (result.status === 'committed') {
            if (result.committedRevision !== input.command.expectedRevision + 1) {
                return uncertain(new Error('Inconsistent committed revision'));
            }
            const acknowledgement = acknowledgementFor(input, result.committedRevision);
            admit(result.committedRevision);
            const snapshot = result.snapshot;
            const readySnapshot = snapshot && snapshot.revision >= result.committedRevision && admit(snapshot.revision);
            // Advance the watermark before awaiting a potentially slow journal write.
            if (!readySnapshot && (ports.authorityEpoch !== undefined || !hasCurrentRestoration())) {
                requireRestoration();
            }
            const sealed = slotBytes({ command: bytes, committedRevision: result.committedRevision });
            const written = await journal.acknowledge(entry, sealed, acknowledgement);
            if (!written.updated) return uncertain(new Error('Pending acknowledgement lost its slot'));
            slot = sealed;
            if (readySnapshot && admit(snapshot.revision)) {
                observeDomain(input.domain, snapshot);
                publication = { ...publication, domains: { ...publication.domains, [input.domain]: snapshot } };
            } else if (!disposed && !hasCurrentRestoration()) {
                requireRestoration();
            }
            return { status: 'committed', acknowledgement, firstAcknowledgement: written.first,
                cleanupPending: !await cleanup(sealed) };
        }
        if (result.status === 'stale') {
            if (!validRevision(result.revision) || result.revision === input.command.expectedRevision) {
                return uncertain(new Error('Stale response has an invalid revision'));
            }
            admit(result.revision);
            // Refresh for explicit caller revalidation. A failure cannot turn a
            // verified stale response into permission to replay the old input.
            await readProjection(false, true).catch(() => undefined);
        }
        await cleanup(entry);
        return result;
    }

    async function observePending(retry: boolean): Promise<CoordinatorResult> {
        try {
            const stored = await journal.read();
            if (stored === null) {
                if (slot !== null && !safeIfAbsent) return uncertain(new Error('Unresolved pending command disappeared'));
                slot = null;
                undispatched = undefined;
                locked = false;
                // An empty journal does not certify a readable workspace. Verify
                // it without replacing the caller's initial projection request.
                if (journal.findAcknowledged) {
                    if (!await readProjection(true, true)) return uncertain(new Error('Gameplay restoration was superseded'));
                } else if (needsRestoration) await readProjection(true, false).catch(() => undefined);
                return { status: 'idle' };
            }
            const record = readSlot(stored);
            if (slot !== null && (ports.authorityEpoch !== undefined || !safeIfAbsent)) {
                const last = readSlot(slot);
                if (ports.authorityEpoch !== undefined && (last.command !== record.command
                    || (last.committedRevision !== null && record.committedRevision === null))) {
                    return quarantinePending('Pending slot was replaced or its seal was lost');
                }
                if (last.command !== record.command) return uncertain(new Error('Unresolved pending command was replaced'));
            }
            slot = stored;
            safeIfAbsent = false;
            block();
            const input = readCommand(record.command);
            const rejection = ports.validate(input);
            if (rejection) return uncertain(new Error('Stored command is unsupported: ' + rejection));
            const observation = await ports.recover(input, record.committedRevision !== null);
            if (observation.status === 'quarantined') return settle(input, record.command, stored, observation);
            if (ports.authorityEpoch !== undefined) {
                if (!journal.readAcknowledgement) return quarantinePending('Durable acknowledgement evidence is unavailable');
                const saved = await journal.readAcknowledgement(input.command.commandId);
                if (record.committedRevision === null ? saved !== null : !saved
                    || saved.commandId !== input.command.commandId || saved.domain !== input.domain
                    || saved.authorityEpoch !== input.command.authorityEpoch || saved.committedRevision !== record.committedRevision) {
                    return quarantinePending('Pending slot and durable acknowledgement disagree');
                }
            }
            if (record.committedRevision !== null) {
                if (observation.status !== 'committed' || observation.committedRevision !== record.committedRevision) {
                    return uncertain(new Error('Sealed pending command has no matching gameplay receipt'));
                }
                const acknowledgement = acknowledgementFor(input, record.committedRevision);
                admit(record.committedRevision);
                requireRestoration();
                await readProjection(true, true).catch(() => undefined);
                return { status: 'committed', acknowledgement, firstAcknowledgement: false, cleanupPending: !await cleanup(stored) };
            }
            if (observation.status === 'retryable' && undispatched?.entry === stored
                && (disposed || !inputIsCurrent(undispatched.input, undispatched.lease))) {
                await cleanup(stored);
                return { status: 'rejected', reason: 'stale-ui-input' };
            }
            if (retry && !disposed && observation.status === 'retryable' && observation.revision === input.command.expectedRevision) {
                if (ports.authorityEpoch !== undefined && !await readProjection(true, false)) {
                    return uncertain(new Error('Gameplay restoration could not be verified for retry'));
                }
                undispatched = undefined;
                const outcome = await settle(input, record.command, stored, await ports.execute(input));
                if (outcome.status === 'committed' && needsRestoration) await readProjection(true, true).catch(() => undefined);
                return outcome;
            }
            const outcome = await settle(input, record.command, stored, observation);
            if (outcome.status === 'committed' || (journal.findAcknowledged && !locked && needsRestoration)) {
                await readProjection(true, true).catch(() => undefined);
            }
            return outcome;
        } catch (error) {
            if (ports.authorityEpoch !== undefined) {
                block();
                requireRestoration();
                return { status: 'quarantined', reason: 'pending', cause: error };
            }
            return uncertain(error);
        }
    }

    function inputIsCurrent(input: GameCommand, lease?: InputLease) {
        if (!lease) return !inputKinds[input.domain]?.includes(input.command.kind);
        return leases.get(input.domain) === lease;
    }

    return {
        prepare<D extends CommandDomain>(domain: D, expectedRevision: number,
            build: (meta: { id(): string; now: string }) => CommandBody<CommandMap[D]>): { domain: D; command: CommandMap[D] } {
            const commandId = metadata.id();
            const now = metadata.now();
            const fields = build({ id: () => metadata.id(), now });
            // Preserve exact body fields, including a present undefined optional field.
            const scope = ports.authorityEpoch === undefined ? {} : { authorityEpoch: ports.authorityEpoch };
            return { domain, command: { ...fields, commandId, expectedRevision, ...scope } as unknown as CommandMap[D] };
        },
        captureInput(domain: CommandDomain): InputLease {
            const lease = leases.get(domain) ?? Object.freeze({ domain });
            leases.set(domain, lease);
            return lease;
        },
        invalidateInput(domain: CommandDomain) { leases.delete(domain); },
        isBlocked,
        needsRestoration() { return needsRestoration; },
        dispose(): Promise<void> {
            disposed = true;
            leases.clear();
            return queue.then(() => undefined);
        },
        publication(): Publication { return { ...publication, domains: { ...publication.domains }, histories: { ...publication.histories } }; },
        refresh(complete = false) { return readProjection(complete, true); },
        async loadHistory(request: HistoryRequest): Promise<boolean> {
            if (disposed) return false;
            const captured = { ...request };
            const ticket = {};
            historyTickets.set(captured.domain, ticket);
            const result = await ports.readHistory(captured);
            if (historyTickets.get(captured.domain) !== ticket || !admit(result.revision)) return false;
            publication = { ...publication, histories: { ...publication.histories, [captured.domain]: result } };
            return true;
        },
        /** Read-only: the durable acknowledgement of this exact command, if any. Never executes it. */
        acknowledged(input: GameCommand): Promise<Acknowledgement | 'conflict' | null> {
            return enqueue(async () => journal.findAcknowledged ? journal.findAcknowledged(readCommand(commandBytes(input))) : null);
        },
        recover() { return enqueue<CoordinatorResult>(() => disposed ? Promise.resolve({ status: 'blocked' }) : observePending(false)); },
        retryPending() { return enqueue<CoordinatorResult>(() => disposed ? Promise.resolve({ status: 'blocked' }) : observePending(true)); },
        submit(request: GameCommand, lease?: InputLease): Promise<CoordinatorResult> {
            if (isBlocked()) return Promise.resolve({ status: 'blocked' });
            let bytes;
            let input;
            try {
                bytes = commandBytes(request);
                input = readCommand(bytes);
                const reason = ports.validate(input);
                if (reason) return Promise.resolve({ status: 'rejected', reason });
            } catch { return Promise.resolve({ status: 'rejected', reason: 'invalid-command' }); }
            const submittedFence = fence;
            return enqueue(async () => {
                if (isBlocked() || fence !== submittedFence) return { status: 'blocked' };
                if (!inputIsCurrent(input, lease)) return { status: 'rejected', reason: 'stale-ui-input' };
                const recorded = slotBytes({ command: bytes, committedRevision: null });
                try {
                    if (journal.findAcknowledged) {
                        const saved = await journal.findAcknowledged(input);
                        if (saved === 'conflict') return { status: 'conflict' };
                        if (saved) {
                            if (saved.committedRevision > publication.revision && admit(saved.committedRevision)) requireRestoration();
                            return { status: 'committed', acknowledgement: saved, firstAcknowledgement: false, cleanupPending: false };
                        }
                        if (disposed || !inputIsCurrent(input, lease)) {
                            return disposed ? { status: 'blocked' } : { status: 'rejected', reason: 'stale-ui-input' };
                        }
                    }
                    safeIfAbsent = true;
                    undispatched = { entry: recorded, input, lease };
                    if (!await journal.compareAndSet(null, recorded)) {
                        undispatched = undefined;
                        return uncertain(new Error('Pending slot is occupied'));
                    }
                    slot = recorded;
                    safeIfAbsent = false;
                    if (ports.authorityEpoch !== undefined) {
                        if (!journal.readAcknowledgement) return quarantinePending('Durable acknowledgement evidence is unavailable');
                        if (await journal.readAcknowledgement(input.command.commandId)) {
                            return quarantinePending('Unsealed pending command already has a durable acknowledgement');
                        }
                    }
                    // Invalidation can happen while the slot is being recorded.
                    if (disposed || !inputIsCurrent(input, lease)) {
                        if (ports.authorityEpoch !== undefined) return observePending(false);
                        await cleanup(recorded);
                        return disposed ? { status: 'blocked' } : { status: 'rejected', reason: 'stale-ui-input' };
                    }
                    undispatched = undefined;
                    return await settle(input, bytes, recorded, await ports.execute(input));
                } catch (error) { return uncertain(error); }
            });
        },
    };
}
