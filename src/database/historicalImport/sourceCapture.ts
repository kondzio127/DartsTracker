import { isAuthorityEpoch } from '../repositories/canonicalReceipt';

export const sourceKey = 'darts-tracker-store-v1';
export const codecVersion = 1;
export const captureLimit = 16_777_216;
export const chunkBytes = 65_536;

export interface Sha256 {
    update(bytes: Uint8Array): void;
    digest(): Uint8Array | Promise<Uint8Array>;
}

/** An incremental provider keeps large captures and staging digests bounded. */
export type CreateSha256 = () => Sha256;
export type SyntheticSourceReader = () => Promise<string | null>;
export interface CaptureIdentity {
    readonly archiveId: string;
    readonly fenceEpoch: string;
}
export interface SourceCapture extends CaptureIdentity {
    readonly present: 0 | 1;
    readonly codeUnits: number;
    readonly sourceDigest: Uint8Array;
    readonly chunks: readonly Uint8Array[];
}

export class SourceCaptureError extends Error {
    constructor(readonly reason: 'acquisition' | 'capacity' | 'identity' | 'archive') {
        super('Historical source capture failed (' + reason + ')');
        this.name = 'SourceCaptureError';
    }
}

export function utf16le(value: string, start = 0, end = value.length): Uint8Array {
    const bytes = new Uint8Array((end - start) * 2);
    for (let index = start, offset = 0; index < end; index++, offset += 2) {
        const unit = value.charCodeAt(index);
        bytes[offset] = unit & 255;
        bytes[offset + 1] = unit >>> 8;
    }
    return bytes;
}

export function le64(value: number): Uint8Array {
    if (value < 0 || !Number.isSafeInteger(value)) throw new RangeError('Invalid unsigned frame length');
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, value % 0x100000000, true);
    view.setUint32(4, Math.floor(value / 0x100000000), true);
    return bytes;
}

export function domainSeparator(name: string): Uint8Array {
    return Uint8Array.from('DartsTracker/' + name + '/1\0', char => char.charCodeAt(0));
}

export function hex(bytes: Uint8Array): string {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
    return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export async function finishDigest(hash: Sha256): Promise<Uint8Array> {
    const bytes = await hash.digest();
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw new TypeError('Invalid SHA-256 provider result');
    return new Uint8Array(bytes);
}

function assertIdentity(identity: CaptureIdentity) {
    if (!isAuthorityEpoch(identity.archiveId) || !isAuthorityEpoch(identity.fenceEpoch)) throw new SourceCaptureError('identity');
}

export function createCaptureIdentity(fenceEpoch: string, randomBytes: (length: number) => Uint8Array): CaptureIdentity {
    const bytes = randomBytes(16);
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) throw new SourceCaptureError('identity');
    const identity = { archiveId: hex(bytes), fenceEpoch };
    assertIdentity(identity);
    return identity;
}

function sourceHash(createSha256: CreateSha256, present: number, length: number) {
    const hash = createSha256();
    for (const bytes of [domainSeparator('source'), le64(sourceKey.length), utf16le(sourceKey),
        Uint8Array.of(present), le64(length)]) hash.update(bytes);
    return hash;
}

export async function captureSource(reader: SyntheticSourceReader, identity: CaptureIdentity,
    createSha256: CreateSha256): Promise<SourceCapture> {
    const reserved = { archiveId: identity.archiveId, fenceEpoch: identity.fenceEpoch };
    assertIdentity(reserved);
    let value;
    try {
        value = await reader();
    } catch {
        throw new SourceCaptureError('acquisition');
    }
    if (value !== null && typeof value !== 'string') throw new SourceCaptureError('acquisition');
    const codeUnits = value?.length ?? 0;
    if (codeUnits > captureLimit) throw new SourceCaptureError('capacity');
    const present = value === null ? 0 : 1;
    const hash = sourceHash(createSha256, present, codeUnits);
    const chunks: Uint8Array[] = [];
    for (let start = 0; value !== null && start < codeUnits; start += chunkBytes / 2) {
        const bytes = utf16le(value, start, Math.min(codeUnits, start + chunkBytes / 2));
        hash.update(bytes);
        if (decodeChunk(bytes) !== value.slice(start, start + chunkBytes / 2)) throw new SourceCaptureError('archive');
        chunks.push(bytes);
    }
    return { ...reserved, present, codeUnits, sourceDigest: await finishDigest(hash), chunks };
}

function decodeChunk(bytes: Uint8Array): string {
    let text = '';
    for (let start = 0; start < bytes.length; start += 8192) {
        const units: number[] = [];
        for (let index = start; index < Math.min(bytes.length, start + 8192); index += 2) {
            units.push(bytes[index] | bytes[index + 1] << 8);
        }
        text += String.fromCharCode(...units);
    }
    return text;
}

export async function openCapture(header: Omit<SourceCapture, 'chunks'>,
    chunks: Iterable<{ index: number; payload: unknown }>, createSha256: CreateSha256): Promise<string | null> {
    assertIdentity(header);
    const { present, codeUnits, sourceDigest } = header;
    if ((present !== 0 && present !== 1) || !Number.isSafeInteger(codeUnits) || codeUnits < 0 ||
        codeUnits > captureLimit || (present === 0 && codeUnits !== 0) ||
        !(sourceDigest instanceof Uint8Array) || sourceDigest.length !== 32) throw new SourceCaptureError('archive');

    const hash = sourceHash(createSha256, present, codeUnits);
    const parts: string[] = [];
    let remaining = codeUnits * 2;
    for (const { index, payload } of chunks) {
        if (index !== parts.length || remaining === 0 || !(payload instanceof Uint8Array) ||
            payload.length !== Math.min(chunkBytes, remaining)) throw new SourceCaptureError('archive');
        const decoded = decodeChunk(payload);
        if (!sameBytes(payload, utf16le(decoded))) throw new SourceCaptureError('archive');
        hash.update(payload);
        parts.push(decoded);
        remaining -= payload.length;
    }
    if (remaining !== 0 || !sameBytes(sourceDigest, await finishDigest(hash))) throw new SourceCaptureError('archive');
    return present === 0 ? null : parts.join('');
}

export async function generatedIdentity(kind: 'classic-workspace' | 'x01-recovered-leg', archiveId: string,
    nodeId: number, createSha256: CreateSha256): Promise<string> {
    if (!isAuthorityEpoch(archiveId)) throw new SourceCaptureError('identity');
    const hash = createSha256();
    hash.update(domainSeparator(kind));
    const id = new Uint8Array(16);
    for (let index = 0; index < id.length; index++) id[index] = parseInt(archiveId.slice(index * 2, index * 2 + 2), 16);
    hash.update(id);
    hash.update(le64(nodeId));
    return (kind === 'classic-workspace' ? 'classic-import-' : 'x01-recovered-') + hex(await finishDigest(hash));
}
