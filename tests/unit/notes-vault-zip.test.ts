/**
 * The ZIP reader of the notes vault page, over ZIP files made here: what each
 * tool writes, and what somebody could write to mislead it.
 */
import JSZip from 'jszip';

import { notesIn, outerFolder } from '@/app/t/[tenantSlug]/(app)/admin/notes-vault/notes-vault-import';
import { listZip, readZipNote, ZIP_MAX_BYTES, ZIP_MAX_FILES, type ZipFile } from '@/app/t/[tenantSlug]/(app)/admin/notes-vault/read-notes-zip';
import { NOTE_MAX_BYTES } from '@/lib/knowledge/notes-vault';
import { makeZip, type ZipEntry } from '../helpers/make-zip';

const blob = (entries: readonly ZipEntry[], options?: Parameters<typeof makeZip>[1]) => new Blob([makeZip(entries, options)]);
const namesOf = async (file: Blob) => (await listZip(file)).map((f) => f.name);
const problemOf = (file: Blob) => listZip(file).then(() => 'none', (e: { problem?: string }) => e.problem ?? String(e));
const only = async (entry: ZipEntry) => {
    const file = blob([entry]);
    return readZipNote(file, (await listZip(file))[0]);
};
/** `text` in code page 866, for Bulgarian letters. */
function in866(text: string): Uint8Array {
    const table = new Map([...new TextDecoder('ibm866').decode(Uint8Array.from({ length: 256 }, (_, i) => i))].map((c, i) => [c, i]));
    return Uint8Array.from([...text].map((c) => table.get(c)!));
}

describe('the names a tool writes', () => {
    it('reads UTF-8 that is announced (Windows) and UTF-8 that is not (macOS)', async () => {
        expect(await namesOf(blob([{ name: 'Политики/Отпуски.md', saysUtf8: true }]))).toEqual(['Политики/Отпуски.md']);
        expect(await namesOf(blob([{ name: 'Политики/Отпуски.md' }]))).toEqual(['Политики/Отпуски.md']);
    });

    it('reads old Windows names, also a short one that happens to be valid UTF-8', async () => {
        expect(new TextDecoder('utf-8', { fatal: true }).decode(in866('цел.md'))).not.toBe('цел.md');
        expect(await namesOf(blob([{ name: in866('цел.md') }, { name: in866('Политики\\Отпуски.md') }]))).toEqual(['цел.md', 'Политики/Отпуски.md']);
    });

    it('keeps an announced UTF-8 name when others are in the old code page', async () => {
        expect(await namesOf(blob([{ name: in866('Политика.md') }, { name: 'Юни.md', saysUtf8: true }]))).toEqual(['Политика.md', 'Юни.md']);
    });

    it('leaves out folder entries and a leading "./"', async () => {
        expect(await namesOf(blob([{ name: 'A/' }, { name: './A/b.md', text: 'x' }]))).toEqual(['A/b.md']);
    });

    it('reads a ZIP another library made, with a comment', async () => {
        const made = new JSZip();
        made.file('Работа/План.md', '# План\nТекст');
        const file = new Blob([await made.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE', comment: 'PK\u0005\u0006 a comment' })]);
        const files = await listZip(file);
        expect(files.map((f) => f.name)).toEqual(['Работа/План.md']);
        expect(await readZipNote(file, files[0])).toEqual({ text: '# План\nТекст' });
    });
});

describe('a ZIP that cannot be used', () => {
    const note = { name: 'a.md', text: 'x' };

    it.each([
        ['text, not a ZIP', new Blob(['not a zip file, only a line of text']), 'DAMAGED'],
        ['nothing at all', new Blob([]), 'DAMAGED'],
        ['cut short', new Blob([makeZip([note, note]).slice(0, -30)]), 'DAMAGED'],
        ['fewer files stated than there are', blob([note, { name: 'b.md' }], { statedCount: 1 }), 'DAMAGED'],
        ['more files stated than there are', blob([note], { statedCount: 2 }), 'DAMAGED'],
        ['a password', blob([note, { ...note, encrypted: true }]), 'ENCRYPTED'],
        ['too many files', blob([note], { statedCount: ZIP_MAX_FILES + 1 }), 'TOO_MANY_FILES'],
        ['the mark of a ZIP with a longer count', blob([note], { statedCount: 0xffff }), 'TOO_MANY_FILES'],
    ])('%s', async (_what, file, problem) => {
        expect(await problemOf(file)).toBe(problem);
    });

    it('reads nothing of a file over the size limit', async () => {
        const slice = jest.fn();
        expect(await problemOf({ size: ZIP_MAX_BYTES + 1, slice } as unknown as Blob)).toBe('TOO_LARGE');
        expect(slice).not.toHaveBeenCalled();
    });

    it('lists every file it holds, however small the stated count, before it refuses', async () => {
        const many = Array.from({ length: ZIP_MAX_FILES + 1 }, (_, i) => ({ name: `${i}.md`, stored: true }));
        expect(await problemOf(blob(many, { statedCount: 1 }))).toBe('TOO_MANY_FILES');
        expect(await listZip(blob(many.slice(1)))).toHaveLength(ZIP_MAX_FILES);
    });

    it('is an empty list when the ZIP is empty', async () => {
        expect(await listZip(blob([]))).toEqual([]);
    });
});

describe('one note', () => {
    it('reads packed and unpacked text, without the byte order mark', async () => {
        expect(await only({ name: 'a.md', text: 'Отпуск: 20 дни' })).toEqual({ text: 'Отпуск: 20 дни' });
        expect(await only({ name: 'a.md', text: 'plain', stored: true })).toEqual({ text: 'plain' });
        expect(await only({ name: 'a.md', text: '\uFEFFwith a mark' })).toEqual({ text: 'with a mark' });
        expect(await only({ name: 'a.md' })).toEqual({ text: '' });
    });

    it('takes a note of exactly the limit and refuses one byte more', async () => {
        expect(await only({ name: 'a.md', text: 'x'.repeat(NOTE_MAX_BYTES) })).toEqual({ text: 'x'.repeat(NOTE_MAX_BYTES) });
        expect(await only({ name: 'a.md', text: 'x'.repeat(NOTE_MAX_BYTES + 1) })).toEqual({ problem: 'TOO_LARGE' });
    });

    it('stops unpacking a note that is larger than the ZIP says', async () => {
        // 20 MB of zeros pack into 20 KB.
        const bomb = { name: 'a.md', bytes: new Uint8Array(20 * 1024 * 1024), statedBytes: 10 };
        const enqueued: number[] = [];
        const real = globalThis.DecompressionStream;
        globalThis.DecompressionStream = class {
            constructor(format: ConstructorParameters<typeof real>[0]) {
                const inner = new real(format);
                const count = new TransformStream<Uint8Array, Uint8Array>({
                    transform(chunk, controller) {
                        enqueued.push(chunk.byteLength);
                        controller.enqueue(chunk);
                    },
                });
                return { writable: inner.writable, readable: inner.readable.pipeThrough(count) } as unknown as DecompressionStream;
            }
        } as unknown as typeof real;
        try {
            expect(await only(bomb)).toEqual({ problem: 'DAMAGED' });
        } finally {
            globalThis.DecompressionStream = real;
        }
        expect(enqueued.reduce((a, b) => a + b, 0)).toBeLessThan(1024 * 1024);
    });

    it.each([
        ['is shorter than the ZIP says', { name: 'a.md', text: 'short', statedBytes: 50 }, 'DAMAGED'],
        ['is packed in a way browsers cannot read', { name: 'a.md', text: 'x', method: 14 }, 'DAMAGED'],
        ['is not packed text at all', { name: 'a.md', text: 'plain words here', stored: true, method: 8 }, 'DAMAGED'],
        ['is Windows-1251 text', { name: 'a.md', bytes: Uint8Array.of(0xcf, 0xf0, 0xe8) }, 'NOT_UTF8'],
        ['is UTF-16 text', { name: 'a.md', bytes: new Uint8Array(Buffer.from('plain', 'utf16le')) }, 'NOT_UTF8'],
    ])('says so when a note %s', async (_what, entry, problem) => {
        expect(await only(entry)).toEqual({ problem });
    });

    it('does not call a note damaged when the file itself is gone', async () => {
        const gone = { slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) } as unknown as Blob;
        await expect(readZipNote(gone, { headerAt: 0, bytes: 1, packedBytes: 1 } as ZipFile)).rejects.toThrow('gone');
    });
});

describe('the notes of a ZIP', () => {
    const vault = ['Политики/Отпуски.md', 'README.md'];
    const listed = async (names: readonly (string | Uint8Array)[]) => {
        const files = await listZip(blob(names.map((name) => ({ name, text: 'x' }))));
        const outer = outerFolder(files.map((f) => f.name));
        return { files, outer };
    };

    it('gives the same paths for a vault zipped with its folder and without', async () => {
        const inside = await listed([...vault.map((p) => `My vault/${p}`), 'My vault/.obsidian/app.json']);
        expect(inside.outer).toEqual({ name: 'My vault', isVault: true });
        const bare = await listed([...vault, '.obsidian/app.json']);
        expect(bare.outer).toBeNull();
        expect(notesIn(inside.files, 'My vault').notes.map((n) => n.path)).toEqual(notesIn(bare.files, null).notes.map((n) => n.path));
    });

    it('asks about one outer folder that says nothing about being the vault', async () => {
        const { files, outer } = await listed(['Policies/Leave.md', 'Policies/Old/Leave.md', '__MACOSX/Policies/._Leave.md', '.DS_Store']);
        expect(outer).toEqual({ name: 'Policies', isVault: false });
        expect(notesIn(files, null)).toMatchObject({ leftOut: { hidden: 2 } });
        expect(notesIn(files, null).notes.map((n) => n.path)).toEqual(['Policies/Leave.md', 'Policies/Old/Leave.md']);
        expect(notesIn(files, 'Policies').notes.map((n) => n.path)).toEqual(['Leave.md', 'Old/Leave.md']);
    });

    it('sees no outer folder when the ZIP has two, or a file beside it', async () => {
        expect((await listed(['A/a.md', 'B/b.md'])).outer).toBeNull();
        expect((await listed(['A/a.md', 'b.md'])).outer).toBeNull();
        expect(outerFolder([])).toBeNull();
    });

    it('never lets a crooked name replace a good note, and counts what it leaves out', async () => {
        const file = blob([
            { name: 'b.md', text: 'GOOD' },
            { name: 'a/../b.md', text: 'BAD' },
            { name: '../up.md', text: 'BAD' },
            { name: '/root.md', text: 'BAD' },
            { name: 'C:/disk.md', text: 'BAD' },
            { name: 'b.md', text: 'SECOND' },
            { name: 'picture.png', text: 'x' },
            { name: 'note.md.pdf', text: 'x' },
            { name: '.trash/old.md', text: 'x' },
        ]);
        const { notes, leftOut } = notesIn(await listZip(file), null);
        expect(notes.map((n) => n.path)).toEqual(['b.md']);
        expect(await readZipNote(file, notes[0].file)).toEqual({ text: 'GOOD' });
        expect(leftOut).toEqual({ notNotes: 2, hidden: 1, badNames: ['a/../b.md', '../up.md', '/root.md', 'C:/disk.md'], sameName: ['b.md'] });
    });

    it('takes the letters macOS writes in two parts as one', async () => {
        const { files } = await listed(['Йордан.md'.normalize('NFD'), 'Йордан.md'.normalize('NFC')]);
        const { notes, leftOut } = notesIn(files, null);
        expect(notes.map((n) => n.path)).toEqual(['Йордан.md'.normalize('NFC')]);
        expect(leftOut.sameName).toHaveLength(1);
    });
});
