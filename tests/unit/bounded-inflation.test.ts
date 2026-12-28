/**
 * The SharePoint import reads a Word file's parts through `inflateEntryBounded`,
 * which counts bytes as they arrive and stops past a limit. The limit is the
 * entry's declared size, so an archive that understates an entry's size is
 * caught while inflating, not after the whole entry is in memory. JSZip reads
 * compressed input in 16 KiB blocks, so the most that is ever held is the
 * limit plus what one block inflates to.
 */
import JSZip from 'jszip';

import {
    ArchiveSizeClaimError,
    inflateEntryBounded,
    type JSZipEntryStream,
} from '@/lib/archive/inflate-entry';
import { understateUncompressedSize } from '../helpers/zip-size-lie';

// Large enough that its compressed bytes span several of JSZip's 16 KiB read
// blocks: one block of zeros can inflate to about 16 MiB, so stopping after the
// first block that crosses the limit is what bounds memory.
const REAL_SIZE = 96 * 1024 * 1024;

async function archive(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('big.pdf', Buffer.alloc(REAL_SIZE));
    zip.file('small.pdf', '%PDF-1.5\nsmall');
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('inflateEntryBounded', () => {
    it('returns an honest entry whole', async () => {
        const zip = await JSZip.loadAsync(await archive());
        const { chunks, size } = await inflateEntryBounded(zip.file('small.pdf')!, 1000, 'small.pdf');
        expect(Buffer.concat(chunks).toString()).toBe('%PDF-1.5\nsmall');
        expect(size).toBe('%PDF-1.5\nsmall'.length);
    });

    it('stops an entry that inflates past the limit, long before its real size', async () => {
        const lying = understateUncompressedSize(await archive(), 'big.pdf', 1000);
        const zip = await JSZip.loadAsync(lying);
        const obj = zip.file('big.pdf')!;

        // Count every byte the decompressor emits, including any after the
        // refusal, to show the stream really stopped.
        let emitted = 0;
        const streamable = obj as unknown as { internalStream(type: 'nodebuffer'): JSZipEntryStream };
        const real = streamable.internalStream.bind(obj);
        streamable.internalStream = (type) => {
            const s = real(type);
            s.on('data', (c) => {
                emitted += c.length;
            });
            return s;
        };

        await expect(inflateEntryBounded(obj, 1064, 'big.pdf')).rejects.toBeInstanceOf(ArchiveSizeClaimError);
        await new Promise((r) => setTimeout(r, 200));
        expect(emitted).toBeLessThan(REAL_SIZE / 2);
    });
});

describe('inflateEntryBounded stream events after it has settled', () => {
    type Handlers = { data?: (c: Buffer) => void; error?: (e: Error) => void; end?: () => void };
    function fakeEntry(): { obj: JSZip.JSZipObject; h: Handlers; paused: () => boolean } {
        const h: Handlers = {};
        let paused = false;
        const stream: JSZipEntryStream = {
            on(event: string, fn: (arg?: never) => void) {
                (h as Record<string, unknown>)[event] = fn;
                return stream;
            },
            pause() { paused = true; return stream; },
            resume() { return stream; },
        } as JSZipEntryStream;
        const obj = { internalStream: () => stream } as unknown as JSZip.JSZipObject;
        return { obj, h, paused: () => paused };
    }

    it('ignores data and errors that arrive after the limit refused the entry', async () => {
        const { obj, h, paused } = fakeEntry();
        const p = inflateEntryBounded(obj, 4, 'x.pdf');
        h.data!(Buffer.from('12345'));
        h.data!(Buffer.from('more'));
        h.error!(new Error('late'));
        h.end!();
        await expect(p).rejects.toBeInstanceOf(ArchiveSizeClaimError);
        expect(paused()).toBe(true);
    });

    it('rejects with the stream error, ignoring a later end', async () => {
        const { obj, h } = fakeEntry();
        const p = inflateEntryBounded(obj, 100, 'x.pdf');
        h.data!(Buffer.from('ab'));
        const boom = new Error('inflate failed');
        h.error!(boom);
        h.end!();
        await expect(p).rejects.toBe(boom);
    });
});
