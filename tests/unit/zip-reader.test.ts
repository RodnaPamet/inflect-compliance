/**
 * The ZIP reader over ranged reads: what it reads out of archives that other
 * tools made, and what it refuses in ones that lie.
 *
 * The archives come from JSZip and, for the ones no library makes, from
 * `zip-builder`; each is served through a source that counts what was read, so
 * "a range at a time" is a number and not a claim.
 */
import { Readable } from 'node:stream';
import { crc32, deflateRawSync } from 'node:zlib';
import JSZip from 'jszip';

import { admitEntry, isMetadataEntry } from '@/lib/archive/entry-rules';
import { openZipEntry, readZipDirectory, ZipEntryDamagedError, ZipError, ZipSizeClaimError, type RangedBytes, type ZipEntry } from '@/lib/archive/zip-reader';
import { bigZip, deflatedOver, smallPart, type BigZipPart } from '../helpers/big-zip';
import { buildZip, type ZipPart } from '../helpers/zip-builder';
import { understateUncompressedSize } from '../helpers/zip-size-lie';

const MIB = 1024 * 1024;

/** Bytes served in small chunks, and how many of them were asked for and taken. */
function served(bytes: Buffer, chunk = 1000): RangedBytes & { asked: number; taken: number } {
    const source = {
        sizeBytes: bytes.length,
        asked: 0,
        taken: 0,
        read: (start: number, end: number) => {
            source.asked += end - start + 1;
            return Readable.from((function* () {
                for (let at = start; at <= end; at += chunk) {
                    const piece = bytes.subarray(at, Math.min(at + chunk, end + 1));
                    source.taken += piece.length;
                    yield piece;
                }
            })());
        },
    };
    return source;
}

const list = (bytes: Buffer, maxEntries = 1000) => readZipDirectory(served(bytes), { maxEntries });
async function contentOf(source: RangedBytes, entry: ZipEntry): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of openZipEntry(source, entry)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
}
/** Path to content, for every entry of kind file. */
async function readAll(bytes: Buffer): Promise<Record<string, string>> {
    const source = served(bytes);
    const out: Record<string, string> = {};
    for (const entry of await readZipDirectory(source, { maxEntries: 1000 })) {
        if (entry.kind === 'file') out[entry.path] = (await contentOf(source, entry)).toString();
    }
    return out;
}
const problemOf = (reading: Promise<unknown>) => reading.then(() => 'read', (err) => (err instanceof ZipError ? err.problem : err));

describe('archives other tools make', () => {
    it.each([['packed', 'DEFLATE'], ['stored', 'STORE']] as const)('reads what JSZip wrote, %s', async (_label, compression) => {
        const zip = new JSZip();
        zip.file('policies/access.txt', 'who may'.repeat(500));
        zip.file('empty.txt', '');
        zip.file('Доклад за одита.txt', 'текст');
        expect(await readAll(await zip.generateAsync({ type: 'nodebuffer', compression }))).toEqual({
            'policies/access.txt': 'who may'.repeat(500), 'empty.txt': '', 'Доклад за одита.txt': 'текст',
        });
    });

    it('reads one written as a stream, whose sizes stand after each file', async () => {
        const zip = new JSZip();
        zip.file('a.txt', 'first'.repeat(1000));
        zip.file('b.txt', 'second');
        const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', streamFiles: true });
        expect(await readAll(bytes)).toEqual({ 'a.txt': 'first'.repeat(1000), 'b.txt': 'second' });
    });

    it('reads a ZIP64 archive: the 64-bit directory, and the 64-bit sizes and places of an entry', async () => {
        const bytes = buildZip([{ name: 'big.txt', body: 'sixty-four', zip64: true }, { name: 'small.txt', body: 'x' }], { zip64: true });
        expect(await readAll(bytes)).toEqual({ 'big.txt': 'sixty-four', 'small.txt': 'x' });
    });

    it.each([[false], [true]])('reads one with something before it and a comment after it (ZIP64: %s)', async (zip64) => {
        const bytes = buildZip([{ name: 'a.txt', body: 'shifted' }], { zip64, comment: 'made by hand PK\x05\x06' });
        expect(await readAll(Buffer.concat([Buffer.from('#!/bin/sh unpack me'.repeat(20)), bytes]))).toEqual({ 'a.txt': 'shifted' });
    });

    it('knows folders, links and files apart', async () => {
        const entries = await list(buildZip([
            { name: 'dir/', body: '' },
            { name: 'dir-by-mark', body: '', attributes: 0x10 },
            { name: 'marked-but-full.txt', body: 'kept', attributes: 0x10 },
            { name: 'link.pdf', body: '/etc/passwd', madeBy: 3, attributes: (0o120777 << 16) >>> 0 },
            { name: 'device', body: '', madeBy: 3, attributes: (0o020644 << 16) >>> 0 },
            { name: 'plain.pdf', body: 'x', madeBy: 3, attributes: (0o100644 << 16) >>> 0 },
        ]));
        expect(entries.map((e) => e.kind)).toEqual(['folder', 'folder', 'file', 'other', 'other', 'file']);
    });

    it('lists both of two entries with one name, each with its own bytes', async () => {
        const source = served(buildZip([{ name: 'same.txt', body: 'one' }, { name: 'same.txt', body: 'two' }]));
        const entries = await readZipDirectory(source, { maxEntries: 10 });
        expect(await Promise.all(entries.map(async (e) => [e.path, (await contentOf(source, e)).toString()]))).toEqual([['same.txt', 'one'], ['same.txt', 'two']]);
    });
});

describe('past 4 GiB from a tool that knows no 64-bit numbers, as the macOS Finder', () => {
    const GIB = 1024 * MIB;
    const piece = Buffer.alloc(MIB, 'p');
    /** A stored file of whole gibibytes. */
    const long = (name: string, gib: number): BigZipPart => ({ name, packed: [{ piece, times: gib * 1024 }], sizeBytes: gib * GIB });

    it.each<[string, BigZipPart[]]>([
        ['two files that pass it together', [smallPart('a.txt', 'first'), long('b.pdf', 3), smallPart('c.txt', 'third'), long('d.pdf', 2), smallPart('e.txt', 'fifth')]],
        ['one file that passes it alone', [smallPart('a.txt', 'first'), long('b.pdf', 5), smallPart('c.txt', 'third')]],
        ['one that passes it twice, first of all', [long('a.pdf', 9), smallPart('b.txt', 'second')]],
        ['files of exactly 4 GiB', [smallPart('a.txt', 'first'), long('b.pdf', 4), smallPart('c.txt', 'third'), long('d.pdf', 8), smallPart('e.txt', 'fifth')]],
    ])('finds every file at its true place and size: %s', async (_label, parts) => {
        const source = bigZip(parts);
        const entries = await readZipDirectory(source, { maxEntries: 100 });
        expect(entries.map((e) => [e.path, e.sizeBytes, e.packedBytes, e.mayBeLarger])).toEqual(parts.map((p) => [p.name, p.sizeBytes, p.sizeBytes, false]));
        for (const [i, part] of parts.entries()) {
            if (part.sizeBytes < MIB) expect(await contentOf(source, entries[i])).toEqual(part.packed[0]);
            else for await (const chunk of openZipEntry(source, entries[i])) { expect((chunk as Buffer)[0]).toBe(piece[0]); break; }
        }
    });

    it('asks for few places, however many files there are', async () => {
        const parts = Array.from({ length: 3000 }, (_, i) => (i % 500 === 250 ? long(`${i}.pdf`, 3) : smallPart(`${i}.txt`, `file ${i}`)));
        const source = bigZip(parts);
        const entries = await readZipDirectory(source, { maxEntries: 5000 });
        expect((await contentOf(source, entries[2999])).toString()).toBe('file 2999');
        expect(source.reads).toBeLessThan(150);
        expect(source.asked).toBeLessThan(1 * MIB);
    });

    it('refuses one whose file is at none of the places it can be', async () => {
        const parts = [smallPart('a.txt', 'first'), long('b.pdf', 5), smallPart('c.txt', 'third')];
        const source = bigZip(parts);
        const { read } = source;
        // The name in the middle file's own header is another one.
        source.read = (start, end) => (end - start === 30 + 'b.pdf'.length - 1 ? Readable.from([Buffer.alloc(end - start + 1)]) : read(start, end));
        expect(await problemOf(readZipDirectory(source, { maxEntries: 10 }))).toBe('UNREADABLE');
    });

    describe('a packed file whose size lost 4 GiB', () => {
        const times = 4097;
        const table = { name: 'table.csv', deflated: true, ...deflatedOver(Buffer.alloc(MIB), times) };
        const open = async (part: BigZipPart, parts: BigZipPart[] = []) => {
            const source = bigZip([part, ...parts]);
            const [entry] = await readZipDirectory(source, { maxEntries: 10 });
            return { source, entry };
        };
        const drain = async (stream: Readable) => { let n = 0; for await (const chunk of stream) n += (chunk as Buffer).length; return n; };

        it('is read whole when the caller takes the next size it can have, though the archive itself is small', async () => {
            const { source, entry } = await open(table);
            expect(entry).toMatchObject({ sizeBytes: MIB, mayBeLarger: true });
            const asked: number[] = [];
            expect(await drain(openZipEntry(source, entry, async (to) => { asked.push(to); return true; }))).toBe(times * MIB);
            expect(asked).toEqual([times * MIB]);
        }, 120_000);

        it('is a false size when the caller does not, when nobody is asked, and when it still ends elsewhere', async () => {
            const { source, entry } = await open(table);
            await expect(drain(openZipEntry(source, entry, async () => false))).rejects.toBeInstanceOf(ZipSizeClaimError);
            await expect(drain(openZipEntry(source, entry))).rejects.toBeInstanceOf(ZipSizeClaimError);
            const liar = await open({ ...table, ...deflatedOver(Buffer.alloc(MIB), 4090), sizeBytes: 1000 });
            await expect(drain(openZipEntry(liar.source, liar.entry, async () => true))).rejects.toBeInstanceOf(ZipSizeClaimError);
        }, 120_000);

        it('is held to be at least as large as what it is packed in', async () => {
            // 5 GiB that do not pack: 1 GiB is what the directory says.
            const { entry } = await open({ name: 'noise.pdf', deflated: true, packed: [{ piece, times: 5 * 1024 }], sizeBytes: 5 * GIB }, [smallPart('b.txt', 'b')]);
            expect(entry).toMatchObject({ sizeBytes: 5 * GIB, packedBytes: 5 * GIB, mayBeLarger: true });
        });
    });
});

describe('names', () => {
    const cp866 = (text: string) => encode(text, 'ibm866');
    const cp1251 = (text: string) => encode(text, 'windows-1251');
    const namesOf = async (parts: ZipPart[]) => (await list(buildZip(parts))).map((e) => e.path);

    it('reads the code page an older Windows wrote, for every unmarked name once one is no UTF-8', async () => {
        const names = ['Политика за достъп.pdf', 'Доклади/ОДИТ 2026.docx', 'plain.txt'];
        expect(await namesOf(names.map((n) => ({ name: cp866(n), body: 'x' })))).toEqual(names);
        expect(await namesOf(names.map((n) => ({ name: cp1251(n), body: 'x' })))).toEqual(names);
    });

    it('leaves a marked name as it is beside them, and reads UTF-8 that is not marked', async () => {
        expect(await namesOf([{ name: cp866('Договор.pdf'), body: 'x' }, { name: 'Опис.pdf', body: 'x', utf8: true }])).toEqual(['Договор.pdf', 'Опис.pdf']);
        expect(await namesOf([{ name: 'Опис.pdf', body: 'x' }])).toEqual(['Опис.pdf']);
    });

    it('takes the UTF-8 copy some tools add, only when it was made for this name', async () => {
        const raw = cp866('Договор.pdf');
        const copy = (of: Buffer) => {
            const text = Buffer.from('Договор.pdf');
            const field = Buffer.alloc(9);
            field.writeUInt16LE(0x7075, 0);
            field.writeUInt16LE(5 + text.length, 2);
            field[4] = 1;
            field.writeUInt32LE(crc32(of), 5);
            return Buffer.concat([field, text]);
        };
        expect(await namesOf([{ name: Buffer.from('Dogovor.pdf'), extra: copy(Buffer.from('Dogovor.pdf')), body: 'x' }])).toEqual(['Договор.pdf']);
        expect(await namesOf([{ name: Buffer.from('Dogovor.pdf'), extra: copy(raw), body: 'x' }])).toEqual(['Dogovor.pdf']);
    });

    it('drops the ./ some tools begin a name with, and nothing else of a path', async () => {
        expect(await namesOf([{ name: './a/b.txt', body: 'x' }, { name: '../up.txt', body: 'x' }])).toEqual(['a/b.txt', '../up.txt']);
    });
});

describe('what is refused before anything is unpacked', () => {
    it.each([
        ['bytes that are no ZIP', Buffer.from('this is not a zip archive at all')],
        ['nothing', Buffer.alloc(0)],
        ['an archive cut short', buildZip([{ name: 'a.txt', body: 'x'.repeat(5000), store: true }]).subarray(0, 3000)],
        ['a directory with a damaged record', damage(buildZip([{ name: 'a.txt', body: 'x' }]), 0x02014b50)],
        ['a directory that lists fewer than it says', restate(buildZip([{ name: 'a.txt', body: 'x' }]), 10, 2, 8)],
        ['a directory placed past its own end', restate(buildZip([{ name: 'a.txt', body: 'x' }]), 16, 9999, null, 4)],
        ['one part of a split archive', restate(buildZip([{ name: 'a.txt', body: 'x' }]), 4, 1)],
        ['a 64-bit directory that is not there', damage(buildZip([{ name: 'a.txt', body: 'x' }], { zip64: true }), 0x06064b50)],
        ['an entry that runs past the directory', restatePacked(buildZip([{ name: 'a.txt', body: 'x' }]), 5000)],
    ])('%s', async (_label, bytes) => {
        expect(await problemOf(list(bytes))).toBe('UNREADABLE');
    });

    it('more entries than the caller takes, by what the directory holds and not by what it counts', async () => {
        const bytes = buildZip(Array.from({ length: 11 }, (_, i) => ({ name: `f${i}`, body: '' })));
        expect(await problemOf(list(bytes, 10))).toBe('TOO_MANY_ENTRIES');
        expect(await problemOf(list(restate(bytes, 10, 1, 8), 10))).toBe('TOO_MANY_ENTRIES');
        expect(await problemOf(list(bytes, 11))).toBe('read');
    });

    it('entries that share one packed stream, each of an honest ratio', async () => {
        const bytes = buildZip([{ name: 'a.txt', body: 'kernel'.repeat(200) }, { name: 'b.txt', body: 'kernel'.repeat(200), sharesWith: 0 }]);
        expect(await problemOf(list(bytes))).toBe('ENTRIES_OVERLAP');
    });
});

describe('an entry that is not what it says', () => {
    const only = async (bytes: Buffer) => {
        const source = served(bytes, 64 * 1024);
        const [entry] = await readZipDirectory(source, { maxEntries: 10 });
        return { source, entry };
    };

    it('stops one that unpacks past its declared size, long before its end', async () => {
        const zip = new JSZip();
        zip.file('big.pdf', Buffer.alloc(96 * MIB));
        const { source, entry } = await only(understateUncompressedSize(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), 'big.pdf', 1000));
        let out = 0;
        const reading = (async () => { for await (const chunk of openZipEntry(source, entry)) out += (chunk as Buffer).length; })();
        await expect(reading).rejects.toBeInstanceOf(ZipSizeClaimError);
        expect(out).toBeLessThanOrEqual(1000);
    });

    it.each([
        ['unpacks to less than it declares', (b: Buffer) => understateUncompressedSize(b, 'a.txt', 9999)],
        ['has another checksum', (b: Buffer) => restateEntry(b, 16, 1)],
        ['does not unpack', (b: Buffer) => { const out = Buffer.from(b); out.fill(0xff, 40, 60); return out; }],
        ['has no header where the directory says', (b: Buffer) => damage(b, 0x04034b50)],
    ])('says one is damaged that %s', async (_label, change) => {
        const { source, entry } = await only(change(buildZip([{ name: 'a.txt', body: 'plain text '.repeat(300) }])));
        await expect(contentOf(source, entry)).rejects.toBeInstanceOf(ZipEntryDamagedError);
    });

    it('throws a fault of the store as it came, not as damage', async () => {
        const { source, entry } = await only(buildZip([{ name: 'a.txt', body: 'x'.repeat(5000), store: true }]));
        const away = { ...source, read: () => Readable.from((async function* () { yield Buffer.alloc(0); throw new Error('the store is away'); })()) };
        await expect(contentOf(away, entry)).rejects.toThrow('the store is away');
    });
});

describe('reading a range at a time', () => {
    const noise = (size: number) => { const b = Buffer.alloc(size); for (let i = 0; i < size; i += 4) b.writeUInt32LE((i * 2654435761) >>> 0, i); return b; };

    it('lists an archive from its end alone, and reads one entry without the others', async () => {
        const bytes = buildZip([{ name: 'a.bin', body: noise(3 * MIB), store: true }, { name: 'b.txt', body: 'found' }, { name: 'c.bin', body: noise(3 * MIB), store: true }]);
        const source = served(bytes);
        const entries = await readZipDirectory(source, { maxEntries: 10 });
        expect(source.asked).toBeLessThan(200 * 1024);
        source.asked = 0;
        expect((await contentOf(source, entries[1])).toString()).toBe('found');
        expect(source.asked).toBeLessThan(200);
    });

    it('stops reading when the reader leaves', async () => {
        const source = served(buildZip([{ name: 'a.bin', body: noise(4 * MIB), store: true }]), 64 * 1024);
        const [entry] = await readZipDirectory(source, { maxEntries: 10 });
        source.taken = 0;
        for await (const chunk of openZipEntry(source, entry)) { expect(chunk.length).toBeGreaterThan(0); break; }
        await new Promise((resolve) => setImmediate(resolve));
        expect(source.taken).toBeLessThan(2 * MIB);
    });
});

describe('what an entry may be', () => {
    const judged = async (part: ZipPart) => admitEntry((await list(buildZip([part])))[0]);

    it.each<[string, ZipPart, unknown]>([
        ['a file, by its own name', { name: 'a/b/report.pdf', body: 'x' }, { name: 'report.pdf' }],
        ['a path that climbs out', { name: '../../etc/passwd.txt', body: 'x' }, { refused: 'unsafe-path' }],
        ['a link', { name: 'link.pdf', body: '/etc/passwd', madeBy: 3, attributes: (0o120777 << 16) >>> 0 }, { refused: 'not-a-file' }],
        ['an encrypted file', { name: 'secret.pdf', body: 'x', encrypted: true }, { refused: 'encrypted' }],
        ['a packing it cannot undo', { name: 'old.pdf', body: 'x', method: 9 }, { refused: 'unknown-compression' }],
        ['an archive inside the archive', { name: 'more/inner.ZIP', body: 'x' }, { refused: 'nested-archive' }],
        ['a bomb', { name: 'zeros.pdf', body: Buffer.alloc(3 * MIB) }, { refused: 'zip-bomb-ratio' }],
    ])('%s', async (_label, part, expected) => {
        expect(await judged(part)).toEqual(expected);
    });

    it("knows macOS's own files", () => {
        expect(['__MACOSX/a/._b.pdf', 'docs/.DS_Store', 'docs/._b.pdf'].every(isMetadataEntry)).toBe(true);
        expect(['docs/b.pdf', 'my.DS_Store', 'x__MACOSX/a'].some(isMetadataEntry)).toBe(false);
    });
});

/** Text in a single-byte code page. */
function encode(text: string, codePage: string): Buffer {
    const decoder = new TextDecoder(codePage);
    const table = new Map(Array.from({ length: 256 }, (_, byte) => [decoder.decode(Uint8Array.of(byte)), byte]));
    return Buffer.from([...text].map((letter) => table.get(letter) ?? 0x3f));
}

/** Spoil the first record with this signature. */
function damage(zip: Buffer, signature: number): Buffer {
    const out = Buffer.from(zip);
    const mark = Buffer.alloc(4);
    mark.writeUInt32LE(signature);
    out.writeUInt32LE(0x11111111, out.indexOf(mark));
    return out;
}

/** Change a number of the end record (and its twin). */
function restate(zip: Buffer, at: number, value: number, twin: number | null = null, width = 2): Buffer {
    const out = Buffer.from(zip);
    const end = out.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    out.writeUIntLE(value, end + at, width);
    if (twin !== null) out.writeUIntLE(value, end + twin, width);
    return out;
}

/** Change a number of the first directory record. */
function restateEntry(zip: Buffer, at: number, value: number): Buffer {
    const out = Buffer.from(zip);
    out.writeUInt32LE(value, out.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + at);
    return out;
}
function restatePacked(zip: Buffer, packed: number): Buffer {
    return restateEntry(zip, 20, packed);
}

it('unpacks what zlib packed, as a check on the helper itself', async () => {
    expect((await list(buildZip([{ name: 'a', body: 'abc'.repeat(100) }])))[0].packedBytes).toBe(deflateRawSync('abc'.repeat(100)).length);
});
