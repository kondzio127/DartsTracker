
import type { PlayerCommand } from '../database/repositories/playerRepository';
import type { X01Command } from '../database/repositories/x01Repository';
import type { ClassicCommand } from '../database/repositories/classicRepository';
import type { StandardPracticeCommand } from '../database/repositories/standardPracticeRepository';

export interface CommandMap {
    player: PlayerCommand;
    x01: X01Command;
    classic: ClassicCommand;
    'standard-practice': StandardPracticeCommand;
}
export type CommandDomain = keyof CommandMap;
export type GameCommand = { [D in CommandDomain]: { domain: D; command: CommandMap[D] } }[CommandDomain];

export interface Acknowledgement {
    domain: CommandDomain;
    commandId: string;
    committedRevision: number;
    authorityEpoch?: string;
}

export interface PendingCommandStorage {
    /** Read the single slot; null means it is verifiably empty. */
    read(): Promise<string | null>;
    compareAndSet(expected: string | null, next: string | null): Promise<boolean>;
    /** Required for imported work. Return the paired durable acknowledgement for the ID, if any. */
    readAcknowledgement?(commandId: string): Promise<Acknowledgement | null>;
    /** Detect an already acknowledged submission before opening a new pending slot. */
    findAcknowledged?(input: GameCommand): Promise<Acknowledgement | 'conflict' | null>;
    /**
     * Seal the expected slot and record the acknowledgement atomically. The
     * identity is globally unique. Matching repeats return first=false.
     */
    acknowledge(expected: string, sealed: string, receipt: Acknowledgement): Promise<{ updated: boolean; first: boolean }>;
}

type Value = null | boolean | string | number
    | ['undefined'] | ['negative-zero'] | ['array', Value[]] | ['object', [string, Value][]];

function encode(value: unknown, parents = new Set<object>()): Value {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
    if (value === undefined) return ['undefined'];
    if (typeof value === 'number' && Number.isFinite(value)) return Object.is(value, -0) ? ['negative-zero'] : value;
    if (typeof value !== 'object' || parents.has(value)) throw new TypeError('Command must contain acyclic plain data');
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
        throw new TypeError('Unsupported command object');
    }
    const keys = Reflect.ownKeys(value);
    const properties = array ? keys.filter(key => key !== 'length') : keys;
    if (properties.some(key => {
        const field = Object.getOwnPropertyDescriptor(value, key);
        return typeof key !== 'string' || !field?.enumerable || !('value' in field);
    })) throw new TypeError('Command must contain enumerable data fields');
    parents.add(value);
    try {
        if (array) {
            if (properties.length !== value.length || properties.some((key, i) => key !== String(i))) {
                throw new TypeError('Command arrays must be dense');
            }
            return ['array', value.map(item => encode(item, parents))];
        }
        const record = value as Record<string, unknown>;
        return ['object', (properties as string[]).sort().map(key => [key, encode(record[key], parents)])];
    } finally { parents.delete(value); }
}

function decode(value: unknown): unknown {
    if (value === null || typeof value === 'boolean' || typeof value === 'string'
        || (typeof value === 'number' && Number.isFinite(value))) return value;
    if (!Array.isArray(value)) throw new Error('Unreadable pending command');
    if (value.length === 1 && value[0] === 'undefined') return undefined;
    if (value.length === 1 && value[0] === 'negative-zero') return -0;
    if (value.length !== 2 || !Array.isArray(value[1])) throw new Error('Unreadable command data');
    if (value[0] === 'array') return value[1].map(decode);
    if (value[0] !== 'object') throw new Error('Unsupported command encoding');
    const records = value[1].map(field => {
        if (!Array.isArray(field) || field.length !== 2 || typeof field[0] !== 'string') throw new Error('Unreadable command field');
        return [field[0], decode(field[1])];
    });
    return Object.fromEntries(records);
}

const domains: readonly CommandDomain[] = ['player', 'x01', 'classic', 'standard-practice'];
export function commandBytes(input: GameCommand): string { return JSON.stringify(encode(input)); }
export function readCommand(bytes: string): GameCommand {
    const value = decode(JSON.parse(bytes)) as GameCommand | null;
    if (!value || !domains.includes(value.domain) || !value.command || commandBytes(value) !== bytes
        || Object.keys(value).length !== 2 || typeof value.command.commandId !== 'string'
        || !Number.isSafeInteger(value.command.expectedRevision) || value.command.expectedRevision < 0) {
        throw new Error('Invalid pending command');
    }
    return value;
}

export interface JournalSlot { command: string; committedRevision: number | null }

export function slotBytes(slot: JournalSlot): string {
    const epoch = readCommand(slot.command).command.authorityEpoch;
    return JSON.stringify(epoch === undefined ? [1, slot.command, slot.committedRevision]
        : [2, epoch, slot.command, slot.committedRevision]);
}
export function readSlot(encoded: string): JournalSlot {
    const value = JSON.parse(encoded);
    if (!Array.isArray(value) || (value[0] === 1 ? value.length !== 3 : value[0] !== 2 || value.length !== 4)) {
        throw new Error('Unsupported pending-command slot');
    }
    const [bytes, committedRevision] = value.slice(value[0]);
    if (typeof bytes !== 'string') throw new Error('Unreadable pending command');
    const { command } = readCommand(bytes);
    if (committedRevision !== null && (!Number.isSafeInteger(committedRevision) || committedRevision !== command.expectedRevision + 1)) {
        throw new Error('Invalid acknowledged revision');
    }
    const slot = { command: bytes, committedRevision };
    if (slotBytes(slot) !== encoded) throw new Error('Noncanonical pending-command slot');
    return slot;
}
