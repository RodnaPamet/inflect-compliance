/** Writes ZIP files byte by byte, so a test can make the ones no tool would. */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntry {
    /** Bytes for a name in an old code page. */
    readonly name: string | Uint8Array;
    readonly text?: string;
    readonly bytes?: Uint8Array;
    /** Says the name is UTF-8, as modern Windows does. macOS does not. */
    readonly saysUtf8?: boolean;
    readonly stored?: boolean;
    readonly encrypted?: boolean;
    /** The size the ZIP states, when it is not the real one. */
    readonly statedBytes?: number;
    /** The checksum the ZIP states, when it is not the real one. */
    readonly statedCrc?: number;
    readonly method?: number;
}

const SMALL_BYTES = 4096;
/**
 * zlib takes a quarter of a megabyte outside the heap for each part it packs,
 * however small, and V8 collects the whole heap for every 64 of them: a test
 * that makes hundreds of files stood still for seconds at a time in a full test
 * process. This takes under forty kilobytes.
 */
const FOR_A_SMALL_PART = { windowBits: 12, memLevel: 4, chunkSize: SMALL_BYTES };

export function makeZip(entries: readonly ZipEntry[], options: { readonly statedCount?: number; readonly comment?: string } = {}): Uint8Array<ArrayBuffer> {
    const files: Buffer[] = [];
    const directory: Buffer[] = [];
    let at = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const bytes = Buffer.from(entry.bytes ?? entry.text ?? '');
        const packed = entry.stored ? bytes : deflateRawSync(bytes, bytes.length > SMALL_BYTES ? {} : FOR_A_SMALL_PART);
        const flags = (entry.saysUtf8 ? 0x800 : 0) | (entry.encrypted ? 1 : 0);
        const method = entry.method ?? (entry.stored ? 0 : 8);
        // From "flags" to "extra length", the same in both headers.
        const shared = Buffer.alloc(24);
        shared.writeUInt16LE(flags, 0);
        shared.writeUInt16LE(method, 2);
        shared.writeUInt32LE(entry.statedCrc ?? crc32(bytes), 8);
        shared.writeUInt32LE(packed.length, 12);
        shared.writeUInt32LE(entry.statedBytes ?? bytes.length, 16);
        shared.writeUInt16LE(name.length, 20);
        const file = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4, 20, 0]), shared, name, packed]);
        const place = Buffer.alloc(14);
        place.writeUInt32LE(at, 10);
        directory.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0, 20, 0]), shared, place, name]));
        files.push(file);
        at += file.length;
    }
    const comment = Buffer.from(options.comment ?? '');
    const listed = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(options.statedCount ?? entries.length, 8);
    end.writeUInt16LE(options.statedCount ?? entries.length, 10);
    end.writeUInt32LE(listed.length, 12);
    end.writeUInt32LE(at, 16);
    end.writeUInt16LE(comment.length, 20);
    return new Uint8Array(Buffer.concat([...files, listed, end, comment]));
}
