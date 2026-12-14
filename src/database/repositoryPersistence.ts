import { createPersistenceCoordinator, type PersistencePorts, type RepositoryOutcome } from '../application/persistenceCoordinator';
import type { GameCommand, PendingCommandStorage } from '../application/pendingCommand';
import { createApplicationReads } from './applicationReads';
import { commandFailure, createCommandAuthority, type AuthorityContext, type PreparedIdentity, type RepositoryDatabase } from './repositories/commandProtocol';
import { createPlayerRepository, preparePlayerCommand } from './repositories/playerRepository';
import { createX01Repository, prepareX01Command } from './repositories/x01Repository';
import { createClassicRepository, prepareClassicCommand } from './repositories/classicRepository';
import { createStandardPracticeRepository } from './repositories/standardPracticeRepository';
import { preparePractice } from './repositories/standardPracticeCommands';

export function prepareGameCommand(input: GameCommand): PreparedIdentity | string {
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
export function createRepositoryPorts(database: RepositoryDatabase, context: AuthorityContext): PersistencePorts {
    const authority = createCommandAuthority(database, context);
    const player = createPlayerRepository(authority);
    const x01 = createX01Repository(authority);
    const classic = createClassicRepository(authority);
    const practice = createStandardPracticeRepository(authority);
    const reads = createApplicationReads(database, authority);

    function dispatch(operation: 'execute' | 'recover', input: GameCommand, sealed: boolean): Promise<RepositoryOutcome> {
        switch (input.domain) {
            case 'player': return player[operation](input.command, sealed);
            case 'x01': return x01[operation](input.command, sealed);
            case 'classic': return classic[operation](input.command, sealed);
            case 'standard-practice': return practice[operation](input.command, sealed);
        }
    }

    async function resolve(operation: 'execute' | 'recover', input: GameCommand, sealed = false): Promise<RepositoryOutcome> {
        if (operation === 'recover') authority.invalidate();
        const result = await dispatch(operation, input, sealed);
        if (result.status !== 'uncertain') return result;
        authority.invalidate();
        // A bad projection can obscure a successful save. The same canonical
        // receipt verifier can prove a commit independently. Absence here does
        // not certify a retry or replace a repository's uncertain result.
        const identity = prepareGameCommand(input);
        if (typeof identity === 'string') return result;
        try {
            const receipt = await authority.probe(identity, sealed);
            if (receipt?.status === 'committed') return receipt;
        } catch (error) {
            const failure = commandFailure(error);
            if (failure.status === 'quarantined') return failure;
            if (authority.epoch !== undefined) return { status: 'quarantined', reason: 'authority', cause: error };
        }
        return result;
    }

    return {
        ...reads,
        authorityEpoch: authority.epoch,
        async restore() {
            try { return await reads.restore(); }
            catch (error) { authority.invalidate(); throw error; }
        },
        validate(input) {
            const identity = prepareGameCommand(input);
            return typeof identity === 'string' ? identity : undefined;
        },
        execute: input => resolve('execute', input),
        recover: (input, sealed) => resolve('recover', input, sealed),
    };
}

export function createRepositoryPersistence(database: RepositoryDatabase, journal: PendingCommandStorage,
    metadata: { id(): string; now(): string }, context: AuthorityContext) {
    const coordinator = createPersistenceCoordinator(createRepositoryPorts(database, context), journal, metadata);
    return { coordinator, reads: createApplicationReads(database) };
}
