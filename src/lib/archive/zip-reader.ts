/**
 * Reading a ZIP of any size where it lies, a range at a time.
 *
 * The directory at the end of the archive says where every entry is, so nothing
 * is read whole: `readZipDirectory` takes the end and the directory, and
 * `openZipEntry` streams one entry's own bytes. What is in memory is the list of
 * entries and one chunk.
 *
 * The archive is somebody else's, so what it says is checked before it is used:
 *
 *   - entries may not overlap. A small archive whose entries share one packed
 *     stream would unpack to a thousand times what each entry admits to;
 *   - an entry yields the bytes it declared and not one more (`ZipSizeClaimError`),
 *     and its checksum is the declared one (`ZipEntryDamagedError`).
 *
 * ZIP64 is read, and an archive with something before it (a self-extracting
 * one). So is one past 4 GiB from a tool that knows no ZIP64, the macOS Finder
 * among them: its sizes and places are what is left of the true ones after whole
 * times 4 GiB (`unwrappedPlaces`). An archive split over several files, and a packing
 * other than none or deflate, are not read.
 *
 * @module lib/archive/zip-reader
 */
import { pipeline, Readable } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';
import { decodeZipNames, extraField, type RawZipName } from './zip-names';

/** Where the archive's bytes come from. Both ends of a range are included. */
export interface RangedBytes {
    readonly sizeBytes: number;
    read(start: number, end: number): Readable;
}

export interface ZipEntry {
    /** The full path in the archive. */
    readonly path: string;
    /** `other` is a link, a device or another thing that is no file. */
    readonly kind: 'file' | 'folder' | 'other';
    readonly encrypted: boolean;
    /** Packed in a way `openZipEntry` can undo. */
    readonly readable: boolean;
    readonly packedBytes: number;
    /** The size the entry declares; the least it can be when it `mayBeLarger`. */
    readonly sizeBytes: number;
    /**
     * The size is stated in 32 bits and the packed bytes could hold 4 GiB more,
     * so it may be short of whole times 4 GiB. Only unpacking tells.
     */
    readonly mayBeLarger: boolean;
    readonly deflated: boolean;
    readonly crc32: number;
    readonly headerAt: number;
    /** Where what follows the entry begins. */
    readonly endsAt: number;
}

export type ZipProblem =
    /** Not a ZIP, or one cut short or split over several files. */
    | 'UNREADABLE'
    | 'TOO_MANY_ENTRIES'
    /** Two entries claim the same bytes. */
    | 'ENTRIES_OVERLAP';

/** The archive as a whole cannot be read. */
export class ZipError extends Error {
    constructor(readonly problem: ZipProblem, message: string) {
        super(message);
        this.name = 'ZipError';
    }
}

/** One entry's bytes are not what the archive says. The others may be fine. */
export class ZipEntryDamagedError extends Error {
    constructor(path: string) {
        super(`The archive entry "${path}" is damaged`);
        this.name = 'ZipEntryDamagedError';
    }
}

/**
 * An entry unpacks to more than it declared. Every check made before unpacking
 * read those claims, so nothing else in the archive can be trusted either.
 */
export class ZipSizeClaimError extends Error {
    constructor(path: string, declared: number) {
        super(`The archive entry "${path}" unpacks to more than the ${declared} bytes it declares`);
        this.name = 'ZipSizeClaimError';
    }
}

const END_RECORD = 0x06054b50;
const END_RECORD_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const END64_LOCATOR = 0x07064b50;
const END64_LOCATOR_BYTES = 20;
const END64_RECORD = 0x06064b50;
const END64_RECORD_BYTES = 56;
const DIRECTORY_ENTRY = 0x02014b50;
const DIRECTORY_ENTRY_BYTES = 46;
const FILE_HEADER = 0x04034b50;
const FILE_HEADER_BYTES = 30;
const ZIP64_FIELD = 0x0001;
const FULL_16 = 0xffff;
const FULL_32 = 0xffffffff;
/** What a number written in 32 bits loses whole times of. */
export const WRAP_BYTES = 2 ** 32;
/** Deflate packs nothing tighter than this. */
const DEFLATE_MOST = 1032;
/** The most a directory may take: some 200,000 ordinary entries. */
const MAX_DIRECTORY_BYTES = 32 * 1024 * 1024;

/** Read on past an entry rather than hang up, when no more than this follows it. */
const DRAINED_BYTES = 64 * 1024;

const STORED = 0;
const DEFLATED = 8;

const unreadable = (what: string) => new ZipError('UNREADABLE', `Not a readable ZIP archive: ${what}`);

/** A 64-bit number as a JavaScript one. No object is past the exact range. */
function big(bytes: Buffer, at: number): number {
    const value = bytes.readBigUInt64LE(at);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw unreadable('a size past any file');
    return Number(value);
}

async function readRange(source: RangedBytes, start: number, end: number): Promise<Buffer> {
    if (start < 0 || end >= source.sizeBytes || end < start) throw unreadable('it points outside itself');
    const chunks: Buffer[] = [];
    for await (const chunk of source.read(start, end)) chunks.push(chunk as Buffer);
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== end - start + 1) throw unreadable('it is cut short');
    return bytes;
}

interface DirectoryPlace {
    readonly start: number;
    readonly bytes: number;
    readonly entries: number;
    /** What every stated position is short of: the bytes before the archive. */
    readonly shift: number;
    /** Past 4 GiB with no 64-bit numbers: each place and size may have lost whole times 4 GiB. */
    readonly wrapped: boolean;
}

/** The end record, and the ZIP64 one it defers to. */
async function findDirectory(source: RangedBytes): Promise<DirectoryPlace> {
    if (source.sizeBytes < END_RECORD_BYTES) throw unreadable('it is too short');
    const tailAt = Math.max(0, source.sizeBytes - END_RECORD_BYTES - MAX_COMMENT_BYTES - END64_LOCATOR_BYTES);
    const tail = await readRange(source, tailAt, source.sizeBytes - 1);
    let end = tail.length - END_RECORD_BYTES;
    while (end >= 0 && !(tail.readUInt32LE(end) === END_RECORD && end + END_RECORD_BYTES + tail.readUInt16LE(end + 20) <= tail.length)) end--;
    if (end < 0) throw unreadable('it has no directory');

    let [disk, diskEntries, entries, bytes, start] = [
        tail.readUInt16LE(end + 4), tail.readUInt16LE(end + 8), tail.readUInt16LE(end + 10), tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16),
    ];
    let directoryEnd = tailAt + end;
    const locator = end - END64_LOCATOR_BYTES;
    const has64 = locator >= 0 && tail.readUInt32LE(locator) === END64_LOCATOR;
    if (has64) {
        const end64 = await findEnd64(source, big(tail, locator + 8), tailAt + locator);
        [disk, diskEntries, entries, bytes, start] = [
            end64.record.readUInt32LE(16), big(end64.record, 24), big(end64.record, 32), big(end64.record, 40), big(end64.record, 48),
        ];
        directoryEnd = end64.at;
    } else if (entries === FULL_16 && bytes === FULL_32) {
        throw unreadable('its directory is missing');
    }
    if (disk !== 0 || diskEntries !== entries) throw unreadable('it is one part of a split archive');
    if (bytes > MAX_DIRECTORY_BYTES) throw new ZipError('TOO_MANY_ENTRIES', 'The archive lists too many entries');
    const place = directoryEnd - bytes;
    if (place < start) throw unreadable('its directory is misplaced');
    const wrapped = !has64 && place >= WRAP_BYTES && (place - start) % WRAP_BYTES === 0;
    return { start: place, bytes, entries, shift: wrapped ? 0 : place - start, wrapped };
}

/** The ZIP64 end record: where the locator says, or right before the locator when something precedes the archive. */
async function findEnd64(source: RangedBytes, stated: number, locatorAt: number): Promise<{ record: Buffer; at: number }> {
    for (const at of [stated, locatorAt - END64_RECORD_BYTES]) {
        if (at < 0 || at + END64_RECORD_BYTES > locatorAt) continue;
        const record = await readRange(source, at, at + END64_RECORD_BYTES - 1);
        if (record.readUInt32LE(0) === END64_RECORD) return { record, at };
    }
    throw unreadable('its 64-bit directory is missing');
}

interface RawEntry extends RawZipName {
    readonly madeBy: number;
    readonly flags: number;
    readonly method: number;
    readonly crc32: number;
    readonly packedBytes: number;
    readonly sizeBytes: number;
    readonly attributes: number;
    readonly headerAt: number;
    /** It has the field for 64-bit numbers, so the ones outside it are whole. */
    readonly has64: boolean;
}

/** One directory record at `at`, or `null` when it is not all there yet. */
function rawEntry(from: Buffer, at: number): { entry: RawEntry; next: number } | null {
    if (at + DIRECTORY_ENTRY_BYTES > from.length) return null;
    if (from.readUInt32LE(at) !== DIRECTORY_ENTRY) throw unreadable('its directory is damaged');
    const nameEnd = at + DIRECTORY_ENTRY_BYTES + from.readUInt16LE(at + 28);
    const extraEnd = nameEnd + from.readUInt16LE(at + 30);
    const next = extraEnd + from.readUInt16LE(at + 32);
    if (next > from.length) return null;
    const flags = from.readUInt16LE(at + 8);
    // Copies, so the list does not keep the directory's chunks alive.
    const extra = Buffer.from(from.subarray(nameEnd, extraEnd));
    const sizes = { packed: from.readUInt32LE(at + 20), size: from.readUInt32LE(at + 24), header: from.readUInt32LE(at + 42) };
    // The 64-bit field holds only the numbers that did not fit, in this order.
    const wide = extraField(extra, ZIP64_FIELD);
    let wideAt = 0;
    const widened = (value: number): number => {
        if (value !== FULL_32) return value;
        if (!wide || wideAt + 8 > wide.length) return value;
        wideAt += 8;
        return big(wide, wideAt - 8);
    };
    const sizeBytes = widened(sizes.size);
    const packedBytes = widened(sizes.packed);
    return {
        entry: {
            bytes: Buffer.from(from.subarray(at + DIRECTORY_ENTRY_BYTES, nameEnd)),
            saysUtf8: (flags & 0x800) !== 0,
            extra,
            madeBy: from.readUInt16LE(at + 4) >>> 8,
            flags,
            method: from.readUInt16LE(at + 10),
            crc32: from.readUInt32LE(at + 16),
            packedBytes,
            sizeBytes,
            attributes: from.readUInt32LE(at + 38),
            headerAt: widened(sizes.header),
            has64: Boolean(wide),
        },
        next,
    };
}

const UNIX = 3;
const MACOS = 19;

function kindOf(raw: RawEntry, path: string): ZipEntry['kind'] {
    if (path.endsWith('/') || ((raw.attributes & 0x10) !== 0 && raw.sizeBytes === 0)) return 'folder';
    if (raw.madeBy !== UNIX && raw.madeBy !== MACOS) return 'file';
    const type = (raw.attributes >>> 16) & 0o170000;
    if (type === 0o040000) return 'folder';
    return type === 0 || type === 0o100000 ? 'file' : 'other';
}

/**
 * Every entry of the archive, in the directory's order. Refuses, before
 * anything is unpacked, an archive that lists more than `maxEntries` things of
 * any kind or whose entries overlap.
 */
export async function readZipDirectory(source: RangedBytes, { maxEntries }: { maxEntries: number }): Promise<ZipEntry[]> {
    const place = await findDirectory(source);
    const found: RawEntry[] = [];
    if (place.bytes > 0) {
        let held: Buffer = Buffer.alloc(0);
        for await (const chunk of source.read(place.start, place.start + place.bytes - 1)) {
            held = held.length === 0 ? (chunk as Buffer) : Buffer.concat([held, chunk as Buffer]);
            let at = 0;
            for (let read = rawEntry(held, at); read; read = rawEntry(held, at)) {
                if (found.push(read.entry) > maxEntries) throw new ZipError('TOO_MANY_ENTRIES', `The archive lists more than ${maxEntries} entries`);
                at = read.next;
            }
            held = held.subarray(at);
        }
        if (held.length > 0) throw unreadable('its directory is damaged');
    }
    // A tool that knows no ZIP64 counts past 65,535 from zero again.
    if (found.length !== place.entries && found.length % (FULL_16 + 1) !== place.entries) throw unreadable('its directory is incomplete');

    const paths = decodeZipNames(found);
    const headers = place.wrapped ? await unwrappedPlaces(source, found, place.start) : found.map((raw) => raw.headerAt + place.shift);
    const extents = entryExtents(found, headers, place);
    return found.map((raw, i) => {
        const { packedBytes, endsAt } = extents[i];
        const sizeBytes = place.wrapped && !raw.has64 ? leastSize(raw, packedBytes) : raw.sizeBytes;
        return {
            path: paths[i],
            kind: kindOf(raw, paths[i]),
            encrypted: (raw.flags & 0x1) !== 0,
            readable: raw.method === STORED || raw.method === DEFLATED,
            packedBytes,
            sizeBytes,
            mayBeLarger: !raw.has64 && raw.method === DEFLATED && packedBytes * DEFLATE_MOST >= sizeBytes + WRAP_BYTES,
            deflated: raw.method === DEFLATED,
            crc32: raw.crc32,
            headerAt: headers[i],
            endsAt,
        };
    });
}

/**
 * Where the entries of a wrapped archive begin. Such a tool writes them in the
 * directory's order, so what each place lost never falls from one entry to the
 * next, and the entries that lost the same are found by halving: a few reads
 * for every 4 GiB, whatever the number of entries. The entry's own header, with
 * its name, says which place is the true one.
 */
async function unwrappedPlaces(source: RangedBytes, entries: readonly RawEntry[], directoryAt: number): Promise<number[]> {
    const places = new Array<number>(entries.length);
    const settle = async (from: number, to: number, least: number, most: number): Promise<void> => {
        if (from >= to) return;
        if (least === most) {
            for (let i = from; i < to; i++) places[i] = entries[i].headerAt + least * WRAP_BYTES;
            return;
        }
        const middle = (from + to) >>> 1;
        let laps = least;
        while (!(await hasHeaderAt(source, entries[middle], entries[middle].headerAt + laps * WRAP_BYTES, directoryAt))) {
            if (++laps > most) throw unreadable('an entry is not where it says');
        }
        places[middle] = entries[middle].headerAt + laps * WRAP_BYTES;
        await settle(from, middle, least, laps);
        await settle(middle + 1, to, laps, most);
    };
    await settle(0, entries.length, 0, Math.floor(directoryAt / WRAP_BYTES));
    return places;
}

async function hasHeaderAt(source: RangedBytes, { bytes: name }: RawEntry, at: number, directoryAt: number): Promise<boolean> {
    const end = at + FILE_HEADER_BYTES + name.length;
    if (end > directoryAt) return false;
    const header = await readRange(source, at, end - 1);
    return header.readUInt32LE(0) === FILE_HEADER && header.readUInt16LE(26) === name.length && header.subarray(FILE_HEADER_BYTES).equals(name);
}

/** The least an entry of a wrapped archive can hold, by its packed bytes. */
function leastSize({ method, sizeBytes }: RawEntry, packedBytes: number): number {
    // What does not pack grows by a few bytes for every 16 KB.
    const least = method === STORED ? packedBytes : packedBytes * 0.99 - 1024;
    return sizeBytes + Math.max(0, Math.ceil((least - sizeBytes) / WRAP_BYTES)) * WRAP_BYTES;
}

/** How many packed bytes each entry has, and where it must end: at the next one, or at the directory. */
function entryExtents(entries: readonly RawEntry[], headers: readonly number[], { start, wrapped }: DirectoryPlace): Array<{ packedBytes: number; endsAt: number }> {
    const extents = new Array<{ packedBytes: number; endsAt: number }>(entries.length);
    const byPlace = entries.map((_, i) => i).sort((a, b) => headers[b] - headers[a]);
    let limit = start;
    for (const i of byPlace) {
        const { packedBytes, bytes, has64 } = entries[i];
        const spare = limit - (headers[i] + FILE_HEADER_BYTES + bytes.length + packedBytes);
        if (spare < 0) {
            throw limit === start
                ? unreadable('an entry runs past the end')
                : new ZipError('ENTRIES_OVERLAP', 'Two entries of the archive claim the same bytes');
        }
        // Nothing but its own bytes takes 4 GiB between one entry and the next.
        const lost = wrapped && !has64 ? Math.floor(spare / WRAP_BYTES) * WRAP_BYTES : 0;
        extents[i] = { packedBytes: packedBytes + lost, endsAt: limit };
        limit = headers[i];
    }
    return extents;
}

/** The entry's packed bytes alone: what follows its own header, to its declared packed size. */
async function* packedBytesOf(source: RangedBytes, entry: ZipEntry): AsyncGenerator<Buffer> {
    let header: Buffer | null = Buffer.alloc(0);
    let skip = 0;
    let left = entry.packedBytes;
    let unread = entry.endsAt - entry.headerAt;
    for await (const read of source.read(entry.headerAt, entry.endsAt - 1)) {
        let chunk = read as Buffer;
        unread -= chunk.length;
        if (header) {
            header = Buffer.concat([header, chunk]);
            if (header.length < FILE_HEADER_BYTES) continue;
            if (header.readUInt32LE(0) !== FILE_HEADER) throw new ZipEntryDamagedError(entry.path);
            skip = FILE_HEADER_BYTES + header.readUInt16LE(26) + header.readUInt16LE(28);
            chunk = header;
            header = null;
        }
        const from = Math.min(skip, chunk.length);
        skip -= from;
        const piece = chunk.subarray(from, from + left);
        left -= piece.length;
        if (piece.length > 0) yield piece;
        // A little after the entry is read to its end, so a store keeps the connection for the next one.
        if (skip === 0 && left === 0 && unread > DRAINED_BYTES) return;
    }
    if (left > 0) throw new ZipEntryDamagedError(entry.path);
}

/**
 * One entry's own bytes, unpacked as they are read and checked against what the
 * entry declared. Destroying the stream stops the reading. Only for an entry
 * that is a `readable`, unencrypted file.
 *
 * One that `mayBeLarger` and passes its size is asked about: `mayGrow` gets the
 * next size it can be, and says whether the caller still takes it.
 */
export function openZipEntry(source: RangedBytes, entry: ZipEntry, mayGrow?: (toBytes: number) => Promise<boolean>): Readable {
    return Readable.from(unpacked(source, entry, mayGrow), { objectMode: false });
}

async function* unpacked(source: RangedBytes, entry: ZipEntry, mayGrow?: (toBytes: number) => Promise<boolean>): AsyncGenerator<Buffer> {
    const packed = Readable.from(packedBytesOf(source, entry));
    // The callback is where a fault of the source would go; the loop below throws it too.
    const plain: Readable = entry.deflated ? pipeline(packed, createInflateRaw({ chunkSize: 64 * 1024 }), () => undefined) : packed;
    let size = 0;
    let declared = entry.sizeBytes;
    let sum = 0;
    const falseSize = () => new ZipSizeClaimError(entry.path, entry.sizeBytes);
    try {
        for await (const chunk of plain) {
            size += (chunk as Buffer).length;
            while (size > declared) {
                if (!entry.mayBeLarger || !(await mayGrow?.(declared + WRAP_BYTES))) throw falseSize();
                declared += WRAP_BYTES;
            }
            sum = crc32(chunk as Buffer, sum);
            yield chunk as Buffer;
        }
    } catch (err) {
        // The packed bytes do not unpack. A fault of the store is thrown as it came.
        throw String((err as { code?: unknown }).code).startsWith('Z_') ? new ZipEntryDamagedError(entry.path) : err;
    } finally {
        plain.destroy();
        packed.destroy();
    }
    if (size !== declared && declared > entry.sizeBytes) throw falseSize();
    if (size !== declared || sum !== entry.crc32) throw new ZipEntryDamagedError(entry.path);
}
