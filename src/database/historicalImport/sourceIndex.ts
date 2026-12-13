export const interpretationLimit = 4_194_304;
export const nestingLimit = 128;
export const nodeLimit = 250_000;
export const tokenLimit = 65_536;

export type ValueKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
export interface SourceNode {
    readonly id: number;
    readonly parent: number | null;
    readonly sibling: number;
    readonly occurrence: number | null;
    readonly keyStart: number | null;
    readonly keyEnd: number | null;
    readonly valueStart: number;
    valueEnd: number;
    readonly kind: ValueKind;
    readonly name?: string;
}

type ParseReason = 'syntax' | 'interpretation-limit' | 'nesting-limit' | 'node-limit' | 'key-limit';
export class SourceIndexError extends Error {
    constructor(readonly reason: ParseReason, readonly offset: number) {
        super('Historical source index failed (' + reason + ', code unit ' + offset + ')');
        this.name = 'SourceIndexError';
    }
}

const escapes = new Map([['"', '"'], ['\\', '\\'], ['/', '/'], ['b', '\b'], ['f', '\f'], ['n', '\n'], ['r', '\r'], ['t', '\t']]);
const hexDigit = (code: number) => code >= 48 && code <= 57 ? code - 48
    : code >= 65 && code <= 70 ? code - 55 : code >= 97 && code <= 102 ? code - 87 : -1;
const decimal = (code: number) => code >= 48 && code <= 57;
const whitespace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13;

function stringToken(text: string, start: number, decode: boolean) {
    let segment = start + 1;
    const parts: string[] = [];
    for (let cursor = segment; cursor < text.length; cursor++) {
        if (decode && cursor - start >= tokenLimit) throw new SourceIndexError('key-limit', start + tokenLimit);
        const code = text.charCodeAt(cursor);
        if (code === 34) {
            if (decode) parts.push(text.slice(segment, cursor));
            return { end: cursor + 1, value: parts.join('') };
        }
        if (code < 32) throw new SourceIndexError('syntax', cursor);
        if (code !== 92) continue;
        if (decode) parts.push(text.slice(segment, cursor));
        const escape = text[++cursor];
        let decoded: string | undefined;
        if (escape === 'u') {
            let unit = 0;
            for (let i = 0; i < 4; i++) {
                const digit = hexDigit(text.charCodeAt(++cursor));
                if (digit < 0) throw new SourceIndexError('syntax', cursor);
                unit = unit * 16 + digit;
            }
            decoded = String.fromCharCode(unit);
        } else {
            decoded = escapes.get(escape);
            if (decoded === undefined) throw new SourceIndexError('syntax', cursor);
        }
        if (decode) parts.push(decoded);
        segment = cursor + 1;
    }
    throw new SourceIndexError('syntax', text.length);
}

function numberEnd(text: string, start: number): number {
    let cursor = start;
    const digits = () => {
        if (!decimal(text.charCodeAt(cursor))) throw new SourceIndexError('syntax', cursor);
        do { cursor++; } while (decimal(text.charCodeAt(cursor)));
    };
    if (text[cursor] === '-') cursor++;
    if (text[cursor] === '0') cursor++;
    else digits();
    if (text[cursor] === '.') {
        cursor++;
        digits();
    }
    if (text[cursor] === 'e' || text[cursor] === 'E') {
        cursor++;
        if (text[cursor] === '+' || text[cursor] === '-') cursor++;
        digits();
    }
    return cursor;
}

interface Container {
    node: SourceNode;
    names: Map<string, number> | null;
    count: number;
}

/** Pre-order, complete-document index. Failure leaves no accessible partial result. */
export function indexSource(text: string): SourceIndex {
    if (text.length > interpretationLimit) throw new SourceIndexError('interpretation-limit', interpretationLimit);
    const nodes: SourceNode[] = [];
    const children: number[][] = [];
    const stack: Container[] = [];
    let cursor = 0;
    const skip = () => { while (whitespace(text.charCodeAt(cursor))) cursor++; };

    function value(parent?: Container) {
        skip();
        let keyStart = null, keyEnd = null, occurrence = null;
        let name: string | undefined;
        if (parent?.names) {
            if (text[cursor] !== '"') throw new SourceIndexError('syntax', cursor);
            keyStart = cursor;
            const token = stringToken(text, cursor, true);
            keyEnd = cursor = token.end;
            name = token.value;
            occurrence = parent.names.get(name) ?? 0;
            parent.names.set(name, occurrence + 1);
            skip();
            if (text[cursor] !== ':') throw new SourceIndexError('syntax', cursor);
            cursor++;
            skip();
        }
        if (nodes.length === nodeLimit) throw new SourceIndexError('node-limit', cursor);
        const valueStart = cursor;
        const first = text[cursor];
        let kind: ValueKind;
        if (first === '[' || first === '{') {
            if (stack.length === nestingLimit) throw new SourceIndexError('nesting-limit', cursor);
            cursor++;
            kind = first === '[' ? 'array' : 'object';
        } else if (first === '"') {
            cursor = stringToken(text, cursor, false).end;
            kind = 'string';
        } else if (first === '-' || decimal(text.charCodeAt(cursor))) {
            cursor = numberEnd(text, cursor);
            kind = 'number';
        } else {
            const literal = first === 't' ? 'true' : first === 'f' ? 'false' : first === 'n' ? 'null' : '';
            if (!literal) throw new SourceIndexError('syntax', cursor);
            for (const char of literal) {
                if (text[cursor] !== char) throw new SourceIndexError('syntax', cursor);
                cursor++;
            }
            kind = literal === 'null' ? 'null' : 'boolean';
        }
        const node: SourceNode = { id: nodes.length, parent: parent?.node.id ?? null, sibling: parent?.count ?? 0,
            occurrence, keyStart, keyEnd, valueStart, valueEnd: cursor, kind, name };
        nodes.push(node);
        if (parent) {
            parent.count++;
            children[parent.node.id].push(node.id);
        }
        if (kind === 'object' || kind === 'array') {
            children[node.id] = [];
            stack.push({ node, names: kind === 'object' ? new Map() : null, count: 0 });
        }
    }

    value();
    while (stack.length) {
        const frame = stack[stack.length - 1];
        skip();
        if (text[cursor] === (frame.names ? '}' : ']')) {
            frame.node.valueEnd = ++cursor;
            stack.pop();
        } else {
            if (frame.count > 0) {
                if (text[cursor] !== ',') throw new SourceIndexError('syntax', cursor);
                cursor++;
            }
            value(frame);
        }
    }
    skip();
    if (cursor !== text.length) throw new SourceIndexError('syntax', cursor);
    return new SourceIndex(text, nodes, children);
}

export class SourceIndex {
    constructor(private readonly text: string, readonly nodes: readonly SourceNode[], private readonly children: readonly number[][]) {}

    entries(node: SourceNode) {
        return (this.children[node.id] ?? []).map(id => this.nodes[id]);
    }

    token(node: SourceNode) {
        return this.text.slice(node.valueStart, node.valueEnd);
    }

    string(node: SourceNode): string | undefined {
        if (node.kind === 'string' && node.valueEnd - node.valueStart <= tokenLimit) {
            return stringToken(this.text, node.valueStart, true).value;
        }
    }

    integer(node: SourceNode): number | undefined {
        if (node.kind === 'number' && node.valueEnd - node.valueStart <= tokenLimit) return exactInteger(this.token(node));
    }

    /** Collision evidence can exclude a typed record without making this token admissible. */
    competingIdentity(node: SourceNode, field: 'id' | 'ordinal'): string | number | undefined {
        if (field === 'ordinal') {
            if (node.kind === 'number') return parseInteger(this.token(node));
            return;
        }
        // A typed string contains at most tokenLimit - 2 decoded units, each of which can use six source units.
        if (node.kind !== 'string' || node.valueEnd - node.valueStart > 6 * (tokenLimit - 2) + 2) return;
        const decoded: string = JSON.parse(this.token(node));
        if (decoded.length <= tokenLimit - 2) return decoded;
    }
}

const integralGrammar = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;

/** Establish exact integral magnitude using decimal digits before any binary conversion. */
export function exactInteger(token: string): number | undefined {
    if (token.length > tokenLimit) return;
    return parseInteger(token);
}

function parseInteger(token: string): number | undefined {
    const match = integralGrammar.exec(token);
    if (!match || match[0].length !== token.length) return;
    const [, negative, integer, fraction = '', exponent = '0'] = match;
    const digits = (integer + fraction).replace(/^0+/, '');
    if (!digits) return negative ? -0 : 0;
    // Start at a nonzero digit so an interior zero run cannot be scanned from every offset.
    const lastNonzero = /[1-9]0*$/.exec(digits)!.index;
    const significand = digits.slice(0, lastNonzero + 1);
    const exponentDigits = exponent.replace(/^[+-]?0*/, '');
    // A larger exponent cannot cancel the decimal scale of an interpretation-bounded token.
    if (exponentDigits.length > String(interpretationLimit).length) return;
    const power = Number(exponent) - fraction.length + digits.length - significand.length;
    if (power < 0 || significand.length + power > 16) return;
    const magnitude = Number(significand + '0'.repeat(power));
    if (Number.isSafeInteger(magnitude)) return negative ? -magnitude : magnitude;
}
