/** Verifier-owned preorder occurrence tree. A failed walk returns no nodes. */
export class SourceFailure extends Error {
    constructor(readonly code: string, readonly offset: number) { super(code); }
}
export interface Occurrence {
    id: number;
    parent: number | null;
    sibling: number;
    name: string | null;
    occurrence: number | null;
    keyStart: number | null;
    keyEnd: number | null;
    start: number;
    end: number;
    kind: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
    children: Occurrence[];
    members?: Map<string, Occurrence[]>;
}

export function integral(token: string): number | undefined {
    return token.length <= 65536 ? decimalInteger(token) : undefined;
}

function decimalInteger(token: string): number | undefined {
    const m = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[Ee]([+-]?\d+))?$/.exec(token);
    if (!m || m[0] !== token) return;
    const fraction = m[3] ?? '';
    const digits = (m[2] + fraction).replace(/^0+/, '');
    if (!digits.length) return m[1] ? -0 : 0;
    let end = digits.length;
    while (digits[end - 1] === '0') end--;
    const significant = digits.slice(0, end);
    const power = Number(m[4] ?? '0') - fraction.length + (digits.length - significant.length);
    if (power < 0 || power + significant.length > 16) return;
    const value = Number(m[1] + significant + '0'.repeat(power));
    return Number.isSafeInteger(value) ? value : undefined;
}

/** An overlong token cannot supply a typed field. It can still contradict the uniqueness
 * of a shorter spelling. Only retain decoded strings that could equal a supported token. */
export function collisionIdentity(text: string, node: Occurrence) {
    if (node.end - node.start <= 65536) return scalar(text, node);
    if (node.kind === 'number') return decimalInteger(text.slice(node.start, node.end));
    if (node.kind !== 'string' || node.end - node.start > 6 * 65534 + 2) return;
    const units: string[] = [];
    let start = node.start + 1;
    let length = 0;
    for (let i = start; i < node.end - 1; i++) {
        if (++length > 65534) return;
        if (text[i] !== '\\') continue;
        if (start < i) units.push(text.slice(start, i));
        const end = i + (text[i + 1] === 'u' ? 6 : 2);
        units.push(JSON.parse('"' + text.slice(i, end) + '"'));
        i = end - 1;
        start = end;
    }
    units.push(text.slice(start, node.end - 1));
    return units.join('');
}

export function reconstruct(text: string): Occurrence[] {
    if (text.length > 4194304) throw new SourceFailure('interpretation-limit', 4194304);
    let pos = 0;
    const nodes: Occurrence[] = [];
    const white = /[\x20\t\r\n]*/y;
    const digits = /[0-9]+/y;
    function consume(re: RegExp) {
        re.lastIndex = pos;
        if (!re.test(text)) throw new SourceFailure('syntax', pos);
        pos = re.lastIndex;
    }
    function take(ch: string) {
        if (text[pos] !== ch) throw new SourceFailure('syntax', pos);
        pos++;
    }
    function quoted(key: boolean) {
        const start = pos;
        take('"');
        while (pos < text.length) {
            if (key && pos - start >= 65536) throw new SourceFailure('key-limit', start + 65536);
            const c = text[pos++];
            if (c === '"') return;
            if (c < ' ') throw new SourceFailure('syntax', pos - 1);
            if (c === '\\') {
                if (text[pos] === 'u') {
                    pos++;
                    for (let i = 0; i < 4; i++, pos++) {
                        if (!/[0-9a-fA-F]/.test(text.charAt(pos))) throw new SourceFailure('syntax', pos);
                    }
                } else {
                    if (!text[pos] || !'"\\/bfnrt'.includes(text[pos])) throw new SourceFailure('syntax', pos);
                    pos++;
                }
            }
        }
        throw new SourceFailure('syntax', pos);
    }

    // Desktop recursion is bounded by the codec's 128-container limit.
    function visit(parent: Occurrence | undefined, depth: number) {
        consume(white);
        let keyStart = null;
        let keyEnd = null;
        let name = null;
        let occurrence = null;
        if (parent?.members) {
            keyStart = pos;
            quoted(true);
            keyEnd = pos;
            name = JSON.parse(text.slice(keyStart, keyEnd)) as string;
            occurrence = parent.members.get(name)?.length ?? 0;
            consume(white);
            take(':');
            consume(white);
        }
        if (nodes.length === 250000) throw new SourceFailure('node-limit', pos);
        const c = text[pos];
        const kind = c === '{' ? 'object' : c === '[' ? 'array' : c === '"' ? 'string'
            : c === 'n' ? 'null' : c === 't' || c === 'f' ? 'boolean' : 'number';
        const node: Occurrence = {
            id: nodes.length, parent: parent?.id ?? null, sibling: parent?.children.length ?? 0,
            name, occurrence, keyStart, keyEnd, start: pos, end: pos, kind, children: []
        };
        nodes.push(node);
        parent?.children.push(node);
        if (parent?.members && name !== null) {
            const group = parent.members.get(name);
            if (group) group.push(node);
            else parent.members.set(name, [node]);
        }
        if (kind === 'object' || kind === 'array') {
            if (depth === 128) throw new SourceFailure('nesting-limit', pos);
            pos++;
            if (kind === 'object') node.members = new Map();
            const end = kind === 'array' ? ']' : '}';
            consume(white);
            if (text[pos] !== end) {
                visit(node, depth + 1);
                consume(white);
                while (text[pos] === ',') {
                    pos++;
                    visit(node, depth + 1);
                    consume(white);
                }
            }
            take(end);
        } else if (kind === 'string') quoted(false);
        else if (kind === 'number') {
            if (c === '-') pos++;
            if (text[pos] === '0') pos++;
            else consume(digits);
            if (text[pos] === '.') {
                pos++;
                consume(digits);
            }
            if (text[pos] === 'e' || text[pos] === 'E') {
                pos++;
                if (text[pos] === '-' || text[pos] === '+') pos++;
                consume(digits);
            }
        } else {
            for (const ch of (kind === 'null' ? 'null' : c === 't' ? 'true' : 'false')) take(ch);
        }
        node.end = pos;
    }
    visit(undefined, 0);
    consume(white);
    if (pos !== text.length) throw new SourceFailure('syntax', pos);
    return nodes;
}

export function member(node: Occurrence | undefined, name: string) {
    const entries = node?.members?.get(name);
    return entries?.length === 1 ? entries[0] : undefined;
}

export function scalar(text: string, node: Occurrence | undefined): string | number | boolean | null | undefined {
    if (!node || node.end - node.start > 65536 || node.kind === 'array' || node.kind === 'object') return;
    const token = text.slice(node.start, node.end);
    if (node.kind !== 'number') return JSON.parse(token);
    const value = integral(token);
    // The archived lexeme retains its sign. SQL integer evidence represents either zero as 0.
    return value === 0 ? 0 : value;
}
