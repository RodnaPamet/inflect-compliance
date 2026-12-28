/**
 * Reading the text of a vendor document: what one file may cost, and that the
 * rest of the process keeps answering while it is read. The PDFs are generated
 * here; only the database and the object store are stand-ins.
 */
import { Readable } from 'node:stream';
import type { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import { makeRequestContext } from '../helpers/make-context';

// The real threads, kept so a test can ask whether one is still running.
const mockThreads: Worker[] = [];
jest.mock('node:worker_threads', () => {
    const actual = jest.requireActual<typeof import('node:worker_threads')>('node:worker_threads');
    return {
        ...actual,
        Worker: class extends actual.Worker {
            constructor(...args: ConstructorParameters<typeof Worker>) {
                super(...args);
                mockThreads.push(this);
            }
        },
    };
});
/** A thread that has ended reports the id -1. */
const threadsRunning = () => mockThreads.filter((thread) => thread.threadId !== -1).length;

const db = { fileRecord: { findFirst: jest.fn() } };
let transactionsOpen = 0;
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: async (_ctx: unknown, work: (client: unknown) => Promise<unknown>) => {
        transactionsOpen += 1;
        try {
            return await work(db);
        } finally {
            transactionsOpen -= 1;
        }
    },
}));
const mockReadStream = jest.fn();
jest.mock('@/lib/storage', () => ({
    ...jest.requireActual('@/lib/storage'),
    getProviderByName: () => ({ readStream: (...a: unknown[]) => mockReadStream(...a) }),
}));

import { readPdfText } from '@/app-layer/services/pdf-text';
import { getFileRecordText } from '@/app-layer/services/vendor-doc-text';
import { sanitizeDocText } from '@/app-layer/ai/vendor-doc';

const ctx = makeRequestContext('ADMIN');

/** A PDF of one text stream per page, each page's stream given as PDF operators. */
function pdfOf(pages: Array<string | Buffer>): Buffer {
    const objects: Array<string | Buffer> = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    pages.forEach((page, i) => {
        const stream = deflateSync(page, { level: 9 });
        objects.push(
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
                `/Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
            Buffer.concat([
                Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`),
                stream,
                Buffer.from('\nendstream'),
            ]),
        );
    });
    const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
    let position = parts[0].length;
    const offsets = objects.map((object, i) => {
        const at = position;
        const written = Buffer.concat([
            Buffer.from(`${i + 1} 0 obj\n`),
            Buffer.from(object as Buffer),
            Buffer.from('\nendobj\n'),
        ]);
        parts.push(written);
        position += written.length;
        return at;
    });
    const xref = offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
    parts.push(
        Buffer.from(
            `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}` +
                `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF`,
        ),
    );
    return Buffer.concat(parts);
}
const page = (text: string) => `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;

function stored(bytes: Buffer, mimeType = 'application/pdf') {
    db.fileRecord.findFirst.mockResolvedValue({
        pathKey: 'tenants/tenant-1/vendor/report.pdf',
        mimeType,
        storageProvider: 'local',
        status: 'STORED',
        scanStatus: 'CLEAN',
        sizeBytes: bytes.length,
    });
    mockReadStream.mockImplementation(() => Readable.from([bytes]));
}

beforeEach(() => jest.clearAllMocks());

describe('reading a PDF', () => {
    it('returns the text of each page in order', async () => {
        stored(pdfOf([page('Section one'), page('Section two')]));
        const text = await getFileRecordText(ctx, 'file-1');
        expect(text?.split(/\n+/).filter(Boolean)).toEqual(['Section one', 'Section two']);
    });

    it('reads at most 500 pages', async () => {
        stored(pdfOf(Array.from({ length: 502 }, (_, i) => page(`page-${i + 1}-end`))));
        const text = await getFileRecordText(ctx, 'file-1');
        expect(text).toContain('page-500-end');
        expect(text).not.toContain('page-501-end');
    });

    it('keeps at most 500,000 characters', async () => {
        stored(pdfOf(Array.from({ length: 30 }, () => page('control text '.repeat(3000)))));
        expect((await getFileRecordText(ctx, 'file-1'))?.length).toBe(500_000);
    });

    it('refuses a small file that unpacks far beyond its size, and keeps answering meanwhile', async () => {
        const bytes = pdfOf([Buffer.alloc(300 * 1024 * 1024, ' ')]);
        expect(bytes.length).toBeLessThan(1024 * 1024);
        stored(bytes);

        // Beats counted, not the longest pause: a busy machine or a collection of
        // the 300 MB above can hold this thread for a second or two. Read on this
        // thread, the file would leave no beat at all.
        let beats = 0;
        const heartbeat = setInterval(() => { beats += 1; }, 10);
        try {
            await expect(getFileRecordText(ctx, 'file-1')).rejects.toMatchObject({
                status: 400,
                message: 'This document is too large or too complex to read. Split it into smaller documents.',
            });
        } finally {
            clearInterval(heartbeat);
        }
        expect(beats).toBeGreaterThan(5);
    }, 60_000);

    it('refuses a file that is not a readable PDF', async () => {
        stored(Buffer.from('not a pdf'));
        await expect(getFileRecordText(ctx, 'file-1')).rejects.toMatchObject({
            status: 400,
            message: 'This PDF cannot be read. It may be damaged or password-protected.',
        });
    });
});

describe('the limits on reading a PDF', () => {
    const limits = { maxPages: 500, maxChars: 500_000, deadlineMs: 30_000, maxMemoryBytes: 1024 * 1024 * 1024 };
    const slow = () => pdfOf(Array.from({ length: 400 }, () => page('control text '.repeat(40)).repeat(400)));

    it('ends the thread at the deadline', async () => {
        const started = Date.now();
        const reading = readPdfText(slow(), { ...limits, maxChars: Infinity, deadlineMs: 300 });
        expect(threadsRunning()).toBe(1);
        await expect(reading).resolves.toEqual({ ok: false, reason: 'LIMIT' });
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(threadsRunning()).toBe(0);
    }, 60_000);

    it('ends the thread at the memory limit', async () => {
        const reading = readPdfText(slow(), { ...limits, maxChars: Infinity, maxMemoryBytes: 16 * 1024 * 1024 });
        expect(threadsRunning()).toBe(1);
        await expect(reading).resolves.toEqual({ ok: false, reason: 'LIMIT' });
        expect(threadsRunning()).toBe(0);
    }, 60_000);

    it('ends the thread when the text has been read', async () => {
        const reading = readPdfText(pdfOf([page('Section one')]), limits);
        expect(threadsRunning()).toBe(1);
        await expect(reading).resolves.toEqual({ ok: true, text: '\n\nSection one' });
        expect(threadsRunning()).toBe(0);
    });
});

describe('several documents at once', () => {
    it('reads one at a time, lets a few wait and refuses the rest', async () => {
        stored(pdfOf([page('Section one')]));
        let reading = 0;
        let most = 0;
        mockReadStream.mockImplementation(() =>
            Readable.from(
                (async function* () {
                    reading += 1;
                    most = Math.max(most, reading);
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    reading -= 1;
                    yield pdfOf([page('Section one')]);
                })(),
            ),
        );
        const all = await Promise.allSettled(Array.from({ length: 8 }, () => getFileRecordText(ctx, 'file-1')));
        expect(most).toBe(1);
        expect(all.map((r) => r.status)).toEqual([
            ...Array<string>(5).fill('fulfilled'),
            ...Array<string>(3).fill('rejected'),
        ]);
        expect(all[7]).toMatchObject({
            reason: { status: 429, message: 'Other documents are being read. Try again in a minute.' },
        });
        // The turns are given back: a later document is read.
        await expect(getFileRecordText(ctx, 'file-1')).resolves.toContain('Section one');
    });
});

it('refuses a document over the limit by its recorded size, before reading it', async () => {
    stored(Buffer.from('x'), 'text/plain');
    db.fileRecord.findFirst.mockResolvedValue({ ...(await db.fileRecord.findFirst()), sizeBytes: 25 * 1024 * 1024 + 1 });
    await expect(getFileRecordText(ctx, 'file-1')).rejects.toMatchObject({ status: 400 });
    expect(mockReadStream).not.toHaveBeenCalled();
});

describe('reading a document of another type', () => {
    it('keeps at most 500,000 characters', async () => {
        stored(Buffer.from('x'.repeat(600_000)), 'text/plain');
        db.fileRecord.findFirst.mockResolvedValue({
            pathKey: 'tenants/tenant-1/vendor/report.txt',
            mimeType: 'text/plain',
            storageProvider: 'local',
            status: 'STORED',
            scanStatus: 'CLEAN',
        });
        expect((await getFileRecordText(ctx, 'file-1'))?.length).toBe(500_000);
    });
});

it('holds no database transaction while the file is read', async () => {
    stored(pdfOf([page('Section one')]));
    let openDuringRead: number | undefined;
    mockReadStream.mockImplementation(() => {
        openDuringRead = transactionsOpen;
        return Readable.from([pdfOf([page('Section one')])]);
    });
    await getFileRecordText(ctx, 'file-1');
    expect(openDuringRead).toBe(0);
});

describe('preparing the text for the model', () => {
    it('takes time in proportion to the text, whatever the text is', () => {
        const started = Date.now();
        sanitizeDocText('a'.repeat(500_000));
        expect(Date.now() - started).toBeLessThan(2_000);
    }, 200_000);

    it('still redacts e-mail addresses and telephone numbers', () => {
        expect(sanitizeDocText('Ask first.last+soc2@mail.example.co.uk or +359 2 123 4567.')).toBe(
            'Ask [email] or [phone].',
        );
    });
});
