/**
 * A ZIP past 4 GiB as the macOS Finder writes one: no 64-bit numbers, so every
 * size and place is what is left of the true one after whole times 4 GiB. It is
 * never whole anywhere: the long stretches are made as they are read.
 */
import { Readable } from 'node:stream';
import { constants, crc32, deflateRawSync } from 'node:zlib';

import type { RangedBytes } from '@/lib/archive/zip-reader';

/** `piece` over and over, `times` times. */
export interface Stretch {
    piece: Buffer;
    times: number;
}

export interface BigZipPart {
    name: string;
    /** The packed bytes. */
    packed: Array<Buffer | Stretch>;
    deflated?: boolean;
    sizeBytes: number;
    crc32?: number;
}

const lengthOf = (part: Buffer | Stretch) => (Buffer.isBuffer(part) ? part.length : part.piece.length * part.times);
const total = (parts: ReadonlyArray<Buffer | Stretch>) => parts.reduce((sum, part) => sum + lengthOf(part), 0);
/** The low 32 bits, which is all such a tool writes. */
const low = (n: number) => n % 2 ** 32;

export function smallPart(name: string, text: string): BigZipPart {
    const body = Buffer.from(text);
    return { name, packed: [body], sizeBytes: body.length, crc32: crc32(body) };
}

export function bigZip(parts: readonly BigZipPart[]): RangedBytes & { asked: number; reads: number } {
    const bytes: Array<Buffer | Stretch> = [];
    const directory: Buffer[] = [];
    let at = 0;
    for (const part of parts) {
        const name = Buffer.from(part.name);
        const packedBytes = total(part.packed);
        // macOS writes the sizes after the file and zeros before it.
        const file = Buffer.alloc(30);
        file.writeUInt32LE(0x04034b50, 0);
        file.writeUInt16LE(0x8, 6);
        file.writeUInt16LE(part.deflated ? 8 : 0, 8);
        file.writeUInt16LE(name.length, 26);
        const after = Buffer.alloc(16);
        after.writeUInt32LE(0x08074b50, 0);
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt16LE(0x8, 8);
        entry.writeUInt16LE(part.deflated ? 8 : 0, 10);
        entry.writeUInt32LE(part.crc32 ?? 0, 16);
        entry.writeUInt32LE(low(packedBytes), 20);
        entry.writeUInt32LE(low(part.sizeBytes), 24);
        entry.writeUInt16LE(name.length, 28);
        entry.writeUInt32LE(low(at), 42);
        directory.push(entry, name);
        const written = [file, name, ...part.packed, after];
        bytes.push(...written);
        at += total(written);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(parts.length, 8);
    end.writeUInt16LE(parts.length, 10);
    end.writeUInt32LE(total(directory), 12);
    end.writeUInt32LE(low(at), 16);
    return madeAsRead([...bytes, ...directory, end]);
}

function madeAsRead(parts: ReadonlyArray<Buffer | Stretch>): RangedBytes & { asked: number; reads: number } {
    const source = {
        sizeBytes: total(parts),
        asked: 0,
        reads: 0,
        read: (start: number, end: number) => {
            source.asked += end - start + 1;
            source.reads += 1;
            return Readable.from(slice(parts, start, end + 1));
        },
    };
    return source;
}

function* slice(parts: ReadonlyArray<Buffer | Stretch>, from: number, to: number): Generator<Buffer> {
    let at = 0;
    for (const part of parts) {
        const length = lengthOf(part);
        if (at < to && at + length > from) {
            const piece = Buffer.isBuffer(part) ? part : part.piece;
            let k = Math.floor(Math.max(0, from - at) / piece.length);
            for (; k * piece.length < length && at + k * piece.length < to; k++) {
                const pieceAt = at + k * piece.length;
                yield piece.subarray(Math.max(0, from - pieceAt), Math.min(piece.length, to - pieceAt));
            }
        }
        at += length;
    }
}

/** `piece` packed so that the packed bytes can follow one another, `times` times over, and the end. */
export function deflatedOver(piece: Buffer, times: number): { packed: Array<Buffer | Stretch>; sizeBytes: number; crc32: number } {
    let sum = 0;
    for (let i = 0; i < times; i++) sum = crc32(piece, sum);
    return {
        packed: [{ piece: deflateRawSync(piece, { finishFlush: constants.Z_FULL_FLUSH }), times }, deflateRawSync(Buffer.alloc(0))],
        sizeBytes: piece.length * times,
        crc32: sum,
    };
}
