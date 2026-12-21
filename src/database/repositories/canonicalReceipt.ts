/**
 * Frozen receipt grammar for envelopes 1 and 2. Validate the stored normalized
 * commands without invoking the current writers or scoring rules.
 */
type Check = (value: unknown) => boolean;
const isText: Check = value => typeof value === 'string' && !/[\u0000\uD800-\uDFFF]/u.test(value);
const nonblank: Check = value => isText(value) && (value as string).trim() !== '';
const isBoolean: Check = value => typeof value === 'boolean';
const oneOf = (...choices: unknown[]): Check => value => choices.includes(value);
const integer = (min: number, max = Number.MAX_SAFE_INTEGER): Check =>
    value => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const positive = integer(1);
const slot = integer(0, 2);
const segment = integer(1, 20);
const date: Check = value => isText(value) && Number.isFinite(Date.parse(value as string));
const nullable = (check: Check): Check => value => value === null || check(value);
const tuple = (...checks: Check[]): Check => value =>
    Array.isArray(value) && value.length === checks.length && checks.every((check, i) => check(value[i]));
const object = (fields: Record<string, Check>): Check => value => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const keys = Object.keys(fields);
    const actual = Object.keys(value);
    const record = value as Record<string, unknown>;
    return actual.length === keys.length && keys.every((key, i) => key === actual[i] && fields[key](record[key]));
};
const either = (...checks: Check[]): Check => value => checks.some(check => check(value));
const roster = (max: number): Check => value => Array.isArray(value) && value.length >= 1
    && value.length <= max && value.every(id => isText(id) && id !== '') && new Set(value).size === value.length;

const numericLanding = object({ kind: oneOf('number'), segment, multiplier: oneOf(1, 2, 3) });
const bull = object({ kind: oneOf('bull'), multiplier: oneOf(1, 2) });
const anyRing = object({ kind: oneOf('any-ring'), segment });
const landing = either(numericLanding, bull, object({ kind: oneOf('miss') }));
const source = oneOf('keypad', 'dartboard');
const dart = object({ kind: oneOf('dart'), source, landing,
    intendedTarget: either(numericLanding, bull, anyRing, object({ kind: oneOf('unknown') })) });
const dartList: Check = value => Array.isArray(value) && value.length >= 1 && value.length <= 3 && value.every(dart);
const observation = either(object({ kind: oneOf('dart'), source, landing }),
    object({ kind: oneOf('reported-outcome'), outcome: oneOf('hit', 'target-missed') }));
const x01Context = object({ matchId: nonblank, legId: nonblank, playerId: isText, inputRevision: positive });
const x01Metadata = object({ visitId: nonblank, nextLegId: nonblank, now: nonblank });
const classicContext = object({ workspaceId: nonblank, inputRevision: positive, playerId: isText, dartSlot: slot });
const standardToken = { sessionId: nonblank, inputRevision: positive };
const standardContext = object(standardToken);
const standardTurn = object({ ...standardToken, playerId: isText, dartSlot: slot, target: anyRing });

const editFields = ['name', 'nickname', 'flag'];
const edits: Check = value => {
    if (!Array.isArray(value) || value.length < 1 || value.length > editFields.length) return false;
    let previous = -1;
    for (const item of value) {
        if (!Array.isArray(item) || item.length !== 2) return false;
        const index = editFields.indexOf(item[0]);
        if (index <= previous || !(index === 0 ? nonblank : nullable(isText))(item[1])) return false;
        previous = index;
    }
    return true;
};

const operationsV1: Readonly<Record<string, Readonly<Record<string, Check>>>> = {
    player: {
        create: tuple(nonblank, nonblank, nullable(isText), nullable(isText), oneOf(0, 1), nonblank),
        edit: tuple(isText, edits),
        'set-hidden': tuple(isText, isBoolean),
    },
    x01: {
        'start-match': tuple(nonblank, nonblank, nonblank, roster(Number.MAX_SAFE_INTEGER), integer(2), positive, oneOf('automatic', 'manual')),
        'delete-match': tuple(isText),
        'abandon-match': tuple(x01Context, nonblank),
        'record-dart': tuple(x01Context, x01Metadata, dart),
        'end-visit': tuple(x01Context, x01Metadata),
        'confirm-visit': tuple(x01Context, x01Metadata),
        'undo-dart': tuple(x01Context),
        'undo-visit': tuple(x01Context),
        'undo-checkout': tuple(nonblank, nonblank, nonblank, isBoolean),
        'record-visit': tuple(x01Context, x01Metadata, dartList, nullable(oneOf('end-visit', 'confirm-visit'))),
        'clear-visit': tuple(x01Context),
        'reopen-visit': tuple(x01Context),
    },
    classic: {
        start: tuple(nonblank, roster(4), positive, date),
        dart: tuple(classicContext, isBoolean, nonblank, date),
        undo: tuple(classicContext),
        reset: tuple(classicContext),
    },
    'standard-practice': {
        start: tuple(nonblank, roster(4), date, nullable(standardContext)),
        record: tuple(standardTurn, observation, date),
        abandon: tuple(standardContext, date),
        pause: tuple(standardContext),
        resume: tuple(standardContext),
        undo: tuple(standardContext),
        'undo-winning': tuple(standardContext),
        done: tuple(standardContext),
    },
};

// Version 2 added an envelope epoch and kept the version 1 mutation grammar.
const operationsV2 = operationsV1;

export function isAuthorityEpoch(value: unknown): value is string {
    return typeof value === 'string' && value.length === 32 && /^[0-9a-f]+$/.test(value);
}

export function canonicalReceipt(content: string, epoch: string | undefined): { expectedRevision: number } {
    const value: unknown = JSON.parse(content);
    const version = epoch === undefined ? 1 : 2;
    if (!Array.isArray(value) || value[0] !== version || value.length !== version + 4
        || (version === 2 && value[1] !== epoch) || JSON.stringify(value) !== content) {
        throw new Error('Invalid canonical receipt envelope');
    }
    const [repository, kind, expectedRevision, mutation] = value.slice(version);
    const operations = version === 1 ? operationsV1 : operationsV2;
    if (typeof repository !== 'string' || !Object.prototype.hasOwnProperty.call(operations, repository) ||
        typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(operations[repository], kind)
        || !integer(0, Number.MAX_SAFE_INTEGER - 1)(expectedRevision) || !operations[repository][kind](mutation)) {
        throw new Error('Invalid canonical receipt mutation');
    }
    const token = repository === 'standard-practice' && kind === 'start' ? mutation[3] : mutation[0];
    if (token !== null && typeof token === 'object' && 'inputRevision' in token && token.inputRevision > expectedRevision) {
        throw new Error('Invalid canonical receipt workspace revision');
    }
    return { expectedRevision };
}
