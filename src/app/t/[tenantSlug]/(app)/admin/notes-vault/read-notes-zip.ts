/**
 * Reads a ZIP of notes in the browser. The ZIP itself is never sent anywhere.
 *
 * The directory at the end of the file is read first and must agree with
 * itself, so what is listed is every file there is. Then one note at a time is
 * read from its place in the file, never more than a note may hold, whatever
 * size the ZIP declares. Nothing else in the ZIP is unpacked.
 */
import { NOTE_MAX_BYTES } from '@/lib/knowledge/notes-vault';

export const ZIP_MAX_BYTES = 200 * 1024 * 1024;
export const ZIP_MAX_FILES = 20_000;

export type ZipProblem = 'TOO_LARGE' | 'TOO_MANY_FILES' | 'ENCRYPTED' | 'DAMAGED';

export class NotesZipError extends Error {
    constructor(readonly problem: ZipProblem) {
        super(problem);
        this.name = 'NotesZipError';
    }
}

export interface ZipFile {
    /** As the ZIP writes it, with `/` between folders. */
    readonly name: string;
    readonly method: number;
    readonly packedBytes: number;
    readonly bytes: number;
    readonly headerAt: number;
}

/** Why a note's text could not be read out of the ZIP. */
export type UnreadableNote = 'TOO_LARGE' | 'NOT_UTF8' | 'DAMAGED';

const END_RECORD = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const FILE_HEADER = 0x04034b50;
const END_RECORD_BYTES = 22;
const DIRECTORY_ENTRY_BYTES = 46;
const FILE_HEADER_BYTES = 30;
const MAX_COMMENT_BYTES = 0xffff;

const STORED = 0;
const DEFLATED = 8;

async function viewOf(file: Blob, from: number, to: number): Promise<DataView> {
    return new DataView(await file.slice(from, to).arrayBuffer());
}

function utf8(bytes: Uint8Array): string | null {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

/** Every file in the ZIP. Throws `NotesZipError`. */
export async function listZip(file: Blob): Promise<ZipFile[]> {
    if (file.size > ZIP_MAX_BYTES) throw new NotesZipError('TOO_LARGE');
    const tail = await viewOf(file, Math.max(0, file.size - END_RECORD_BYTES - MAX_COMMENT_BYTES), file.size);
    let end = tail.byteLength - END_RECORD_BYTES;
    while (end >= 0 && !(tail.getUint32(end, true) === END_RECORD && end + END_RECORD_BYTES + tail.getUint16(end + 20, true) === tail.byteLength)) {
        end--;
    }
    if (end < 0) throw new NotesZipError('DAMAGED');

    const stated = tail.getUint16(end + 10, true);
    if (stated > ZIP_MAX_FILES) throw new NotesZipError('TOO_MANY_FILES');
    const from = tail.getUint32(end + 16, true);
    const to = from + tail.getUint32(end + 12, true);
    if (to !== file.size - tail.byteLength + end) throw new NotesZipError('DAMAGED');

    const directory = await viewOf(file, from, to);
    const found: { name: Uint8Array; utf8: boolean; folder: boolean; method: number; packedBytes: number; bytes: number; headerAt: number }[] = [];
    let at = 0;
    while (at < directory.byteLength) {
        if (at + DIRECTORY_ENTRY_BYTES > directory.byteLength || directory.getUint32(at, true) !== DIRECTORY_ENTRY) {
            throw new NotesZipError('DAMAGED');
        }
        const flags = directory.getUint16(at + 8, true);
        const nameBytes = directory.getUint16(at + 28, true);
        const next = at + DIRECTORY_ENTRY_BYTES + nameBytes + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
        if (next > directory.byteLength) throw new NotesZipError('DAMAGED');
        if (found.length === ZIP_MAX_FILES) throw new NotesZipError('TOO_MANY_FILES');
        if (flags & 0x1) throw new NotesZipError('ENCRYPTED');
        found.push({
            name: new Uint8Array(directory.buffer, at + DIRECTORY_ENTRY_BYTES, nameBytes),
            utf8: (flags & 0x800) !== 0,
            folder: (directory.getUint32(at + 38, true) & 0x10) !== 0,
            method: directory.getUint16(at + 10, true),
            packedBytes: directory.getUint32(at + 20, true),
            bytes: directory.getUint32(at + 24, true),
            headerAt: directory.getUint32(at + 42, true),
        });
        at = next;
    }
    if (found.length !== stated) throw new NotesZipError('DAMAGED');

    // macOS writes UTF-8 names without saying so. Windows writes them in the old
    // DOS code page, which for Bulgarian is 866. One such name decides for all,
    // because a short one can happen to be valid UTF-8.
    const dosNames = found.some((entry) => !entry.utf8 && utf8(entry.name) === null);
    const dos = new TextDecoder('ibm866');
    return found
        .map(({ name, utf8: saysUtf8, folder, ...entry }) => ({
            ...entry,
            folder,
            // An old Windows tool writes `\` between folders, and some tools start every name with `./`.
            name: (dosNames && !saysUtf8 ? dos.decode(name) : new TextDecoder().decode(name)).replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''),
        }))
        .filter((entry) => !entry.folder && !entry.name.endsWith('/'))
        .map(({ folder: _folder, ...entry }) => entry);
}

/** One note's text, or why it cannot be read. A file that is gone from the disk throws. */
export async function readZipNote(file: Blob, entry: ZipFile): Promise<{ text: string } | { problem: UnreadableNote }> {
    // Packed text is never much longer than the text.
    if (entry.bytes > NOTE_MAX_BYTES || entry.packedBytes > NOTE_MAX_BYTES + 1024) return { problem: 'TOO_LARGE' };
    const header = await viewOf(file, entry.headerAt, entry.headerAt + FILE_HEADER_BYTES);
    if (header.byteLength < FILE_HEADER_BYTES || header.getUint32(0, true) !== FILE_HEADER) return { problem: 'DAMAGED' };
    const from = entry.headerAt + FILE_HEADER_BYTES + header.getUint16(26, true) + header.getUint16(28, true);
    const packed = file.slice(from, from + entry.packedBytes);
    // Asked outside the `try`, so a file that cannot be read is not called damaged.
    const packedBytes = new Uint8Array(await packed.arrayBuffer());
    if (packedBytes.byteLength !== entry.packedBytes) return { problem: 'DAMAGED' };

    let bytes: Uint8Array | null = null;
    if (entry.method === STORED) bytes = packedBytes.byteLength === entry.bytes ? packedBytes : null;
    else if (entry.method === DEFLATED) bytes = await unpack(packed, entry.bytes);
    if (bytes === null) return { problem: 'DAMAGED' };
    const text = utf8(bytes);
    // A zero character is what UTF-16 text looks like when read as UTF-8.
    return text === null || text.includes('\0') ? { problem: 'NOT_UTF8' } : { text };
}

/** The unpacked bytes, or null when they are not exactly as many as the ZIP says. Stops at the first one too many. */
async function unpack(packed: Blob, size: number): Promise<Uint8Array | null> {
    const out = new Uint8Array(size);
    let filled = 0;
    const reader = packed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return filled === size ? out : null;
            if (filled + value.byteLength > size) {
                void reader.cancel().catch(() => undefined);
                return null;
            }
            out.set(value, filled);
            filled += value.byteLength;
        }
    } catch {
        return null;
    }
}
