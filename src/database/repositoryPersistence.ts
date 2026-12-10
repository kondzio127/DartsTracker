import { createPersistenceCoordinator, type PersistencePorts, type RepositoryOutcome } from '../application/persistenceCoordinator';
import type { GameCommand, PendingCommandStorage } from '../application/pendingCommand';
import { createApplicationReads } from './applicationReads';
import { readReceipts, readRevision, receiptState, revisionNumber, type PreparedIdentity, type RepositoryDatabase } from './repositories/commandProtocol';
import { createPlayerRepository, preparePlayerCommand } from './repositories/playerRepository';
import { createX01Repository, prepareX01Command } from './repositories/x01Repository';
import { createClassicRepository, prepareClassicCommand } from './repositories/classicRepository';
import { createStandardPracticeRepository } from './repositories/standardPracticeRepository';
import { preparePractice } from './repositories/standardPracticeCommands';

function prepare(input: GameCommand): PreparedIdentity | string {
    switch (input.domain) {
        case 'player': return preparePlayerCommand(input.command);
        case 'classic': return prepareClassicCommand(input.command).identity;
        case 'standard-practice': return preparePractice(input.command).identity;
        case 'x01': {
            const prepared = prepareX01Command(input.command);
            return 'status' in prepared ? prepared.reason : prepared.identity;
        }
    }
}

/** Isolated composition. The caller injects one already owned database. */
export function createRepositoryPorts(database: RepositoryDatabase): PersistencePorts {
    const player = createPlayerRepository(database);
    const x01 = createX01Repository(database);
    const classic = createClassicRepository(database);
    const practice = createStandardPracticeRepository(database);

    function dispatch(operation: 'execute' | 'recover', input: GameCommand): Promise<RepositoryOutcome> {
        switch (input.domain) {
            case 'player': return player[operation](input.command);
            case 'x01': return x01[operation](input.command);
            case 'classic': return classic[operation](input.command);
            case 'standard-practice': return practice[operation](input.command);
        }
    }

    async function resolve(operation: 'execute' | 'recover', input: GameCommand): Promise<RepositoryOutcome> {
        const result = await dispatch(operation, input);
        if (result.status !== 'uncertain') return result;
        // A bad projection can obscure a successful save. The same canonical
        // receipt verifier can prove a commit independently. Absence here does
        // not certify a retry or replace a repository's uncertain result.
        const identity = prepare(input);
        if (typeof identity === 'string') return result;
        try {
            const [row, receipts] = await database.transaction([readRevision, readReceipts(identity)]);
            const receipt = receiptState(identity, revisionNumber(row), receipts, false);
            if (receipt?.status === 'committed') return receipt;
        } catch { /* Preserve the original failure when evidence is unavailable. */ }
        return result;
    }

    return {
        ...createApplicationReads(database),
        validate(input) {
            const identity = prepare(input);
            return typeof identity === 'string' ? identity : undefined;
        },
        execute: input => resolve('execute', input),
        recover: input => resolve('recover', input),
    };
}

export function createRepositoryPersistence(database: RepositoryDatabase, journal: PendingCommandStorage,
    metadata: { id(): string; now(): string }) {
    const coordinator = createPersistenceCoordinator(createRepositoryPorts(database), journal, metadata);
    return { coordinator, reads: createApplicationReads(database) };
}
