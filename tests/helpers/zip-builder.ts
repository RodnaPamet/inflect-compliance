/**
 * A ZIP written out record by record, for the archives no library makes: ZIP64,
 * names in a code page, links, encrypted or strangely packed entries, entries
 * that share bytes.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipPart {
    /** Text is written as UTF-8; bytes as they are. */
    name: string | Buffer;
    body: string | Buffer;
    /** Mark the name as UTF-8. */
    utf8?: boolean;
    extra?: Buffer;
    /** Not deflated. */
    store?: boolean;
    /** Say another packing than the one used. */
    method?: number;
    encrypted?: boolean;
    /** 3 is Unix, whose mode is in the upper half of `attributes`. */
    madeBy?: number;
    attributes?: number;
    /** Give the entry's sizes and place as 64-bit numbers. */
    zip64?: boolean;
    /** List the bytes of an earlier part again instead of writing any. */
    sharesWith?: number;
    /** State this size instead of the body's; with `store`, as the packed size too. Goes with `zip64`. */
    claimsBytes?: number;
    claimsCrc?: number;
    /** Bytes that are to stand after the header and are not written here. */
    gapBytes?: number;
}

const wide = (...numbers: number[]) => {
    const field = Buffer.alloc(4 + numbers.length * 8);
    field.writeUInt16LE(1, 0);
    field.writeUInt16LE(numbers.length * 8, 2);
    numbers.forEach((n, i) => field.writeBigUInt64LE(BigInt(n), 4 + i * 8));
    return field;
};

export function buildZip(parts: readonly ZipPart[], { zip64 = false, comment = '' }: { zip64?: boolean; comment?: string } = {}): Buffer {
    const files: Buffer[] = [];
    const directory: Buffer[] = [];
    const places: number[] = [];
    let at = 0;
    for (const part of parts) {
        const name = Buffer.isBuffer(part.name) ? part.name : Buffer.from(part.name);
        const body = Buffer.from(part.body);
        const packed = part.store ? body : deflateRawSync(body);
        const size = part.claimsBytes ?? body.length;
        const packedSize = part.store ? size : packed.length;
        const method = part.method ?? (part.store ? 0 : 8);
        const flags = (part.encrypted ? 1 : 0) | (part.utf8 ? 0x800 : 0);
        const place = part.sharesWith === undefined ? at : places[part.sharesWith];
        places.push(place);

        const shared = Buffer.alloc(22);
        shared.writeUInt16LE(45, 0);
        shared.writeUInt16LE(flags, 2);
        shared.writeUInt16LE(method, 4);
        shared.writeUInt32LE(part.claimsCrc ?? crc32(body), 10);
        shared.writeUInt32LE(part.zip64 ? 0xffffffff : packedSize, 14);
        shared.writeUInt32LE(part.zip64 ? 0xffffffff : size, 18);

        if (part.sharesWith === undefined) {
            const extra = Buffer.concat([part.extra ?? Buffer.alloc(0), part.zip64 ? wide(size, packedSize) : Buffer.alloc(0)]);
            const lengths = Buffer.alloc(4);
            lengths.writeUInt16LE(name.length, 0);
            lengths.writeUInt16LE(extra.length, 2);
            const file = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), shared, lengths, name, extra, packed]);
            files.push(file);
            at += file.length + (part.gapBytes ?? 0);
        }
        const extra = Buffer.concat([part.extra ?? Buffer.alloc(0), part.zip64 ? wide(size, packedSize, place) : Buffer.alloc(0)]);
        const rest = Buffer.alloc(18);
        rest.writeUInt16LE(name.length, 0);
        rest.writeUInt16LE(extra.length, 2);
        rest.writeUInt32LE(part.attributes ?? 0, 10);
        rest.writeUInt32LE(part.zip64 ? 0xffffffff : place, 14);
        directory.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 45, part.madeBy ?? 0]), shared, rest, name, extra]));
    }

    const list = Buffer.concat(directory);
    const tail: Buffer[] = [];
    if (zip64) {
        const end64 = Buffer.alloc(56);
        end64.writeUInt32LE(0x06064b50, 0);
        end64.writeBigUInt64LE(BigInt(44), 4);
        end64.writeUInt16LE(45, 12);
        end64.writeUInt16LE(45, 14);
        end64.writeBigUInt64LE(BigInt(parts.length), 24);
        end64.writeBigUInt64LE(BigInt(parts.length), 32);
        end64.writeBigUInt64LE(BigInt(list.length), 40);
        end64.writeBigUInt64LE(BigInt(at), 48);
        const locator = Buffer.alloc(20);
        locator.writeUInt32LE(0x07064b50, 0);
        locator.writeBigUInt64LE(BigInt(at + list.length), 8);
        locator.writeUInt32LE(1, 16);
        tail.push(end64, locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(zip64 ? 0xffff : parts.length, 8);
    end.writeUInt16LE(zip64 ? 0xffff : parts.length, 10);
    end.writeUInt32LE(zip64 ? 0xffffffff : list.length, 12);
    end.writeUInt32LE(zip64 ? 0xffffffff : at, 16);
    end.writeUInt16LE(Buffer.byteLength(comment), 20);
    return Buffer.concat([...files, list, ...tail, end, Buffer.from(comment)]);
}
