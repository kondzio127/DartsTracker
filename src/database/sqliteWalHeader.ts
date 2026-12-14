export function checkWalHeader(header: Uint8Array) {
    if (header.byteLength !== 32) throw new Error('Invalid SQLite WAL header length');
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const magic = view.getUint32(0);
    const pageSize = view.getUint32(8);
    if ((magic !== 0x377f0682 && magic !== 0x377f0683) || view.getUint32(4) !== 3007000 ||
        pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
        throw new Error('Invalid SQLite WAL header');
    }
    const littleEndian = magic === 0x377f0682;
    let first = 0;
    let second = 0;
    for (let offset = 0; offset < 24; offset += 8) {
        first = (first + view.getUint32(offset, littleEndian) + second) >>> 0;
        second = (second + view.getUint32(offset + 4, littleEndian) + first) >>> 0;
    }
    if (first !== view.getUint32(24) || second !== view.getUint32(28)) throw new Error('Invalid SQLite WAL header checksum');
}
