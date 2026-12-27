/**
 * The package of an .xlsx somebody else wrote: its directory, checked before
 * anything is unpacked, and one entry at a time as a stream.
 *
 * It reads from an open file rather than from memory: JSZip
 * (`src/lib/archive/inflate-entry.ts`) holds the whole package, and hands an
 * entry over from the JavaScript heap. A worksheet of 200,000 rows unpacks to
 * hundreds of megabytes, so here the packed bytes stay on disk and the unpacked
 * ones pass through a piece at a time.
 *
 * Nothing is ever written under an entry's name. The names are checked because
 * a package with a name that climbs, or two entries of one name, was not made
 * by a spreadsheet program, and two readers would disagree about what is in it.
 */
import type { FileHandle } from 'node:fs/promises';
import { pipeline, Readable } from 'node:stream';
import { constants, crc32, createInflateRaw } from 'node:zlib';

import { PIECE_BYTES } from './bytes';
import { TabularRefusal, type TabularLimits } from './types';

export interface ZipEntry {
    name: string;
    method: number;
    encrypted: boolean;
    crc: number;
    packed: number;
    unpacked: number;
    /** Where its local header starts. */
    offset: number;
}

const damaged = () => new TabularRefusal('TABULAR_ARCHIVE_DAMAGED');

const END_SIGNATURE = 0x06054b50;
const END64_SIGNATURE = 0x06064b50;
const END64_LOCATOR_SIGNATURE = 0x07064b50;
const DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
/** An entry of a directory is 46 bytes and its name; this leaves each one 1 KB. */
const DIRECTORY_BYTES_PER_ENTRY = 1024;
/** Below this an odd ratio is a small file, not an attack. */
const RATIO_APPLIES_ABOVE = 16 * 1024 * 1024;

async function readExactly(file: FileHandle, offset: number, length: number): Promise<Buffer> {
    const buffer = Buffer.allocUnsafe(length);
    let at = 0;
    while (at < length) {
        const { bytesRead } = await file.read(buffer, at, length - at, offset + at);
        if (bytesRead === 0) throw damaged();
        at += bytesRead;
    }
    return buffer;
}

/** A 64-bit number that has to be a place or a size in this file. */
function number64(buffer: Buffer, at: number): number {
    const value = buffer.readBigUInt64LE(at);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
    return Number(value);
}

/** Where the directory is, and how many entries it says it has. */
async function findDirectory(file: FileHandle, size: number): Promise<{ offset: number; bytes: number; entries: number; end: number }> {
    if (size < END_BYTES) throw damaged();
    const tailBytes = Math.min(size, END_BYTES + MAX_COMMENT_BYTES);
    const tail = await readExactly(file, size - tailBytes, tailBytes);
    let at = tail.length - END_BYTES;
    while (at >= 0 && !(tail.readUInt32LE(at) === END_SIGNATURE && at + END_BYTES + tail.readUInt16LE(at + 20) <= tail.length)) at--;
    if (at < 0) throw damaged();
    const end = size - tailBytes + at;
    const found = { entries: tail.readUInt16LE(at + 10), bytes: tail.readUInt32LE(at + 12), offset: tail.readUInt32LE(at + 16), end };
    if (found.entries !== 0xffff && found.bytes !== 0xffffffff && found.offset !== 0xffffffff) return found;

    // A field too small for its value sends the reader to the 64-bit record.
    if (end < 20) throw damaged();
    const locator = await readExactly(file, end - 20, 20);
    if (locator.readUInt32LE(0) !== END64_LOCATOR_SIGNATURE) return found;
    const at64 = number64(locator, 8);
    if (at64 + 56 > end) throw damaged();
    const end64 = await readExactly(file, at64, 56);
    if (end64.readUInt32LE(0) !== END64_SIGNATURE) throw damaged();
    return { entries: number64(end64, 32), bytes: number64(end64, 40), offset: number64(end64, 48), end: at64 };
}

/** The sizes and the place a 64-bit entry keeps in its extra field. */
function widen(entry: ZipEntry, extra: Buffer): void {
    if (entry.unpacked !== 0xffffffff && entry.packed !== 0xffffffff && entry.offset !== 0xffffffff) return;
    for (let at = 0; at + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(at);
        const field = extra.subarray(at + 4, at + 4 + extra.readUInt16LE(at + 2));
        at += 4 + extra.readUInt16LE(at + 2);
        if (id !== 0x0001) continue;
        let from = 0;
        const next = () => {
            if (from + 8 > field.length) throw damaged();
            from += 8;
            return number64(field, from - 8);
        };
        if (entry.unpacked === 0xffffffff) entry.unpacked = next();
        if (entry.packed === 0xffffffff) entry.packed = next();
        if (entry.offset === 0xffffffff) entry.offset = next();
        return;
    }
}

function assertSafeName(name: string): void {
    const parts = name.split('/');
    if (name === '' || /[\u0000-\u001f\\:]/.test(name) || name.startsWith('/') || parts.includes('..') || parts.includes('.')) {
        throw new TabularRefusal('TABULAR_ARCHIVE_UNSAFE_NAME');
    }
}

export class ZipFile {
    /** By lower-case name: part names in a package do not depend on case. */
    private readonly entries: Map<string, ZipEntry>;

    private constructor(
        private readonly file: FileHandle,
        entries: Map<string, ZipEntry>,
        private readonly directoryOffset: number,
        private readonly limits: TabularLimits,
    ) {
        this.entries = entries;
    }

    /** Read the directory and check everything it claims. */
    static async open(file: FileHandle, size: number, limits: TabularLimits): Promise<ZipFile> {
        const directory = await findDirectory(file, size);
        if (directory.entries > limits.maxEntries || directory.bytes > limits.maxEntries * DIRECTORY_BYTES_PER_ENTRY) {
            throw new TabularRefusal('TABULAR_ARCHIVE_TOO_MANY_ENTRIES', { limit: limits.maxEntries });
        }
        if (directory.offset + directory.bytes > directory.end) throw damaged();
        const bytes = await readExactly(file, directory.offset, directory.bytes);
        const entries = new Map<string, ZipEntry>();
        let at = 0;
        let packed = 0;
        let unpacked = 0;
        for (let i = 0; i < directory.entries; i++) {
            if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== DIRECTORY_SIGNATURE) throw damaged();
            const nameBytes = bytes.readUInt16LE(at + 28);
            const extraBytes = bytes.readUInt16LE(at + 30);
            const next = at + 46 + nameBytes + extraBytes + bytes.readUInt16LE(at + 32);
            if (next > bytes.length) throw damaged();
            const entry: ZipEntry = {
                name: bytes.toString('utf8', at + 46, at + 46 + nameBytes),
                encrypted: (bytes.readUInt16LE(at + 8) & 1) === 1,
                method: bytes.readUInt16LE(at + 10),
                crc: bytes.readUInt32LE(at + 16),
                packed: bytes.readUInt32LE(at + 20),
                unpacked: bytes.readUInt32LE(at + 24),
                offset: bytes.readUInt32LE(at + 42),
            };
            widen(entry, bytes.subarray(at + 46 + nameBytes, at + 46 + nameBytes + extraBytes));
            at = next;
            assertSafeName(entry.name);
            const key = entry.name.toLowerCase();
            if (entries.has(key)) throw new TabularRefusal('TABULAR_ARCHIVE_UNSAFE_NAME');
            entries.set(key, entry);

            packed += entry.packed;
            unpacked += entry.unpacked;
            if (unpacked > limits.maxInflatedBytes) throw new TabularRefusal('TABULAR_ARCHIVE_BOMB', { limit: limits.maxInflatedBytes });
            if (entry.unpacked > RATIO_APPLIES_ABOVE && entry.unpacked > entry.packed * limits.maxInflateRatio) {
                throw new TabularRefusal('TABULAR_ARCHIVE_BOMB', { limit: limits.maxInflateRatio });
            }
        }
        // More packed bytes than the file has: entries that share theirs.
        if (packed > directory.offset) throw new TabularRefusal('TABULAR_ARCHIVE_BOMB');
        return new ZipFile(file, entries, directory.offset, limits);
    }

    find(name: string): ZipEntry | undefined {
        return this.entries.get(name.toLowerCase());
    }

    /**
     * One entry's unpacked bytes. Refused as soon as more come out than the
     * directory declared, and at the end when fewer did or the checksum differs.
     */
    async *read(entry: ZipEntry): AsyncGenerator<Buffer> {
        if (entry.encrypted) throw new TabularRefusal('TABULAR_PASSWORD_PROTECTED');
        if (entry.method !== 0 && entry.method !== 8) throw damaged();
        const header = await readExactly(this.file, entry.offset, 30);
        if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw damaged();
        const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        if (start + entry.packed > this.directoryOffset) throw damaged();

        let size = 0;
        let crc = 0;
        for await (const piece of entry.method === 0 ? this.packedBytes(start, entry.packed) : this.inflated(start, entry.packed, entry.unpacked)) {
            size += piece.length;
            if (size > entry.unpacked) throw new TabularRefusal('TABULAR_ARCHIVE_BOMB', { limit: Math.min(entry.unpacked, this.limits.maxInflatedBytes) });
            crc = crc32(piece, crc);
            yield piece;
        }
        if (size !== entry.unpacked || crc !== entry.crc) throw damaged();
    }

    private async *packedBytes(start: number, length: number): AsyncGenerator<Buffer> {
        for (let at = 0; at < length; at += PIECE_BYTES) yield await readExactly(this.file, start + at, Math.min(PIECE_BYTES, length - at));
    }

    private async *inflated(start: number, length: number, unpacked: number): AsyncGenerator<Buffer> {
        const packed = Readable.from(this.packedBytes(start, length), { objectMode: false });
        // The output buffer is taken whole at the start: no larger than what the part says it holds, and at least what zlib accepts.
        const inflate = createInflateRaw({ chunkSize: Math.min(PIECE_BYTES, Math.max(constants.Z_MIN_CHUNK, unpacked)) });
        // An error on either side reaches the loop below through `inflate`.
        pipeline(packed, inflate, () => {});
        try {
            for await (const piece of inflate) yield piece as Buffer;
        } catch (err) {
            if (String((err as NodeJS.ErrnoException).code).startsWith('Z_')) throw damaged();
            throw err;
        } finally {
            packed.destroy();
            inflate.destroy();
        }
    }
}
