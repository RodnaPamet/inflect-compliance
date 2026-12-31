/**
 * The pure rules of the PM module's files (Islestone modules A31a and A31b; Islestone's
 * `tests/unit/files/{detect,limits,tus-limits,startup-file-storage,attachment-web}.test.ts`,
 * sub-phases 4.4a and 4.4b, same licensor; its owner decisions 450, 453 and
 * 454): the stored type comes from the bytes, never from the browser or the
 * name; what is refused; the limits and the counter; the object keys; how a
 * scanner's answer is read; the upload's headers; a deployment that could not
 * check a file does not start; what may be served, the local store's token and
 * the headers of a streamed file.
 */
import path from 'node:path';
import { Readable } from 'node:stream';

import { cleanFileName } from '@/app-layer/usecases/pm/file-upload';
import { fileCheckSlot } from '@/lib/pm/files/check-slots';
import { FILE_CHECK_CONCURRENCY, isTemporaryStagedName, stagedUploadPath, temporaryStagedPath } from '@/lib/pm/files/config';
import { previewKindOf } from '@/lib/pm/files/attachments';
import { createDownloadToken, downloadTokenHolds } from '@/lib/pm/files/download-token';
import { fileResponse } from '@/lib/pm/files/http';
import { assertServable, servableRefusal } from '@/lib/pm/files/servable';
import { DETECTION_HEAD_BYTES, detectContentType, extensionOf, looksLikeText, OCTET_STREAM, refusedFile, TEXT_PLAIN } from '@/lib/pm/files/detect';
import { assertPmFileKey, derivedKey, isHeldKey, parsePmFileKey, storedFileKey } from '@/lib/pm/files/keys';
import { effectiveLimits, limitsRefusal, promote, release, remove, reserve, reserveGenerated } from '@/lib/pm/files/limits';
import { scanTimeoutMs, verdictOf } from '@/lib/pm/files/scanner';
import { parseTusCreation } from '@/lib/pm/files/tus';
import { checkProductionPmFiles } from '@/lib/security/startup-pm-files-check';
import type { ScanResult } from '@/lib/storage/av-scan';

const PNG_HEAD = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
const ZIP_HEAD = Buffer.from('504b0304140000000000', 'hex');
const PE_HEAD = Buffer.concat([Buffer.from('4d5a90000300000004000000ffff0000', 'hex'), Buffer.alloc(200)]);
const PDF_HEAD = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n', 'latin1');

describe('the type is read from the bytes (decision 454)', () => {
    it.each([
        ['a PNG', PNG_HEAD, 'image/png'],
        ['a PDF', PDF_HEAD, 'application/pdf'],
        ['a ZIP', ZIP_HEAD, 'application/zip'],
        ['a Windows program', PE_HEAD, 'application/x-msdownload'],
        ['UTF-8 text', Buffer.from('Meeting notes\nсреща в понеделник\n'), TEXT_PLAIN],
        ['an HTML page', Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>'), TEXT_PLAIN],
        ['unknown bytes', Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff, 0x10]), OCTET_STREAM],
        ['nothing', Buffer.alloc(0), OCTET_STREAM],
    ])('%s', async (_what, head, type) => {
        expect(await detectContentType(head)).toBe(type);
    });

    it('an SVG is never an image the browser draws', async () => {
        const svg = await detectContentType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
        expect(['image/png', 'image/jpeg', 'image/gif', 'image/webp']).not.toContain(svg);
    });

    it('text has no control bytes and is valid UTF-8, a character cut at the end aside', () => {
        expect([looksLikeText(Buffer.from('plain\ttext\r\n')), looksLikeText(Buffer.from('я').subarray(0, 1))]).toEqual([true, true]);
        expect([looksLikeText(Buffer.from([0x41, 0x00, 0x42])), looksLikeText(Buffer.from([0xc3, 0x28]))]).toEqual([false, false]);
        expect(DETECTION_HEAD_BYTES).toBe(4100);
    });
});

describe('what is refused', () => {
    it.each([
        ['a program whatever its name', 'application/x-msdownload', 'invoice.pdf', PE_HEAD, 'TYPE'],
        ['a script by its extension', TEXT_PLAIN, 'run.BAT', Buffer.from('echo hi'), 'EXTENSION'],
        ['a Java archive that reads as a ZIP', 'application/zip', 'tool.jar', ZIP_HEAD, 'EXTENSION'],
        ['a script by its first line', TEXT_PLAIN, 'notes.txt', Buffer.from('#!/bin/sh\nrm -rf /\n'), 'SCRIPT'],
        ['not an image', 'image/png', 'shot.png', PNG_HEAD, null],
        ['not a document', 'application/pdf', 'report.pdf', PDF_HEAD, null],
        ['not an archive', 'application/zip', 'photos.zip', ZIP_HEAD, null],
    ])('%s', (_what, contentType, fileName, head, reason) => {
        expect(refusedFile({ contentType, fileName, head })).toBe(reason);
    });

    it("takes the name's last extension", () => {
        expect(['archive.tar.GZ', 'no-extension', '.bashrc', 'a/b.d/c'].map(extensionOf)).toEqual(['gz', '', '', '']);
    });
});

describe('the limits and the counter (decision 453)', () => {
    const big = (n: number) => BigInt(n);
    const ceilings = { maxFileBytes: big(100), maxWorkspaceBytes: big(1000) };
    const none = { maxFileBytes: null, maxWorkspaceBytes: null };

    it('the smaller of the workspace and the ceiling is in force', () => {
        expect(effectiveLimits(ceilings, null)).toEqual(ceilings);
        expect(effectiveLimits(ceilings, { maxFileBytes: big(50), maxWorkspaceBytes: big(5000) })).toEqual({ maxFileBytes: big(50), maxWorkspaceBytes: big(1000) });
    });

    it.each([
        ['nothing set', none, null],
        ['a limit under the ceiling', { ...none, maxFileBytes: big(100) }, null],
        ['zero', { ...none, maxFileBytes: big(0) }, 'LIMIT_NOT_POSITIVE'],
        ['a file limit above the ceiling', { ...none, maxFileBytes: big(101) }, 'FILE_LIMIT_ABOVE_CEILING'],
        ['a total above the ceiling', { ...none, maxWorkspaceBytes: big(1001) }, 'WORKSPACE_LIMIT_ABOVE_CEILING'],
        ['a file limit above the total', { maxFileBytes: big(60), maxWorkspaceBytes: big(50) }, 'FILE_LIMIT_ABOVE_WORKSPACE_LIMIT'],
        ["a total below the ceiling's file limit", { ...none, maxWorkspaceBytes: big(50) }, 'FILE_LIMIT_ABOVE_WORKSPACE_LIMIT'],
    ])('saving %s', (_what, next, refusal) => {
        expect(limitsRefusal(ceilings, next)).toBe(refusal);
    });

    it('reserves up to the total, the reservations of others counted, and moves the bytes once', () => {
        const usage = { byteCount: big(900), reservedByteCount: big(40) };
        expect(reserve(usage, ceilings, big(101))).toEqual({ ok: false, reason: 'TOO_LARGE' });
        expect(reserve(usage, ceilings, big(61))).toEqual({ ok: false, reason: 'LIMIT_REACHED' });
        expect(reserve(usage, ceilings, big(60))).toEqual({ ok: true, usage: { byteCount: big(900), reservedByteCount: big(100) } });
        expect(promote(usage, big(40))).toEqual({ byteCount: big(940), reservedByteCount: big(0) });
        expect(release(usage, big(40))).toEqual({ byteCount: big(900), reservedByteCount: big(0) });
        expect(remove(usage, big(900))).toEqual({ byteCount: big(0), reservedByteCount: big(40) });
    });

    it("reserves a file the module makes past the total, and never past the file ceiling", () => {
        const usage = { byteCount: big(990), reservedByteCount: big(10) };
        expect(reserveGenerated(usage, ceilings, big(100))).toEqual({ ok: true, usage: { byteCount: big(990), reservedByteCount: big(110) } });
        expect([reserveGenerated(usage, ceilings, big(101)), reserveGenerated(usage, ceilings, big(0))]).toEqual([
            { ok: false, reason: 'TOO_LARGE' },
            { ok: false, reason: 'TOO_LARGE' },
        ]);
    });

    it('never goes below zero, whatever is taken twice', () => {
        const usage = { byteCount: big(5), reservedByteCount: big(5) };
        expect([promote(usage, big(9)), release(usage, big(9)), remove(usage, big(9))]).toEqual([
            { byteCount: big(10), reservedByteCount: big(0) },
            { byteCount: big(5), reservedByteCount: big(0) },
            { byteCount: big(0), reservedByteCount: big(5) },
        ]);
    });
});

describe('the object keys', () => {
    const at = { tenantId: 'tenant-a', storedFileId: 'clfile1', createdAt: new Date('2026-12-31T23:30:00Z') };

    it('are ids and a month, in the workspace, and read back to their parts', () => {
        const key = storedFileKey(at, 'pm-files');
        expect(key).toBe('tenants/tenant-a/pm-files/2026/12/clfile1');
        expect(parsePmFileKey(key)).toEqual({ tenantId: 'tenant-a', area: 'pm-files', storedFileId: 'clfile1' });
        expect(derivedKey(at, 'thumbnail')).toBe('tenants/tenant-a/pm-derived/2026/12/clfile1.thumbnail');
        expect([isHeldKey(storedFileKey(at, 'pm-held')), isHeldKey(key)]).toEqual([true, false]);
    });

    it.each([
        ["another workspace's", 'tenants/tenant-b/pm-files/2026/12/clfile1'],
        ["evidence's area", 'tenants/tenant-a/evidence/2026/12/clfile1'],
        ['a path that climbs', 'tenants/tenant-a/pm-files/2026/12/../../../x'],
        ['a derived kind in the files area', 'tenants/tenant-a/pm-files/2026/12/clfile1.thumbnail'],
        ['a derived key with no kind', 'tenants/tenant-a/pm-derived/2026/12/clfile1'],
    ])('refuse %s', (_what, key) => {
        expect(() => assertPmFileKey(key, 'tenant-a')).toThrow();
    });

    it('a temporary file on the staging volume is known by its name, and an upload is not one (#6906)', () => {
        const root = path.dirname(stagedUploadPath('a'.repeat(25)));
        for (const kind of ['pdf', 'import'] as const) {
            const file = temporaryStagedPath(kind);
            expect(path.dirname(file)).toBe(root);
            expect(isTemporaryStagedName(path.basename(file))).toBe(true);
            expect([`${path.basename(file)}.json`, `x${path.basename(file)}`, `${path.basename(file)}\n`].filter(isTemporaryStagedName)).toEqual([]);
        }
        expect(['a'.repeat(25), 'imports', 'pdf-', 'import-1.part'].filter(isTemporaryStagedName)).toEqual([]);
    });

    it('are never built from an id with a separator in it', () => {
        expect(() => storedFileKey({ ...at, storedFileId: '../x' }, 'pm-files')).toThrow();
        expect(() => stagedUploadPath('../../etc/passwd')).toThrow('Not an upload id');
    });
});

describe("a scanner's answer", () => {
    const answer = (over: Partial<ScanResult>) => verdictOf({ status: 'CLEAN', engine: 'clamav', durationMs: 1, ...over } as ScanResult).kind;

    it.each([
        ['clean', {}, 'CLEAN'],
        ['a signature', { status: 'INFECTED', threat: 'Win.Test.EICAR_HDB-1' }, 'FOUND'],
        ['past what the scanner opens', { status: 'INFECTED', threat: 'Heuristics.Limits.Exceeded.MaxFileSize' }, 'UNCHECKABLE'],
        ['an encrypted archive', { status: 'INFECTED', threat: 'Heuristics.Encrypted.Zip' }, 'UNCHECKABLE'],
        ['larger than it reads', { status: 'ERROR', rawOutput: 'INSTREAM size limit exceeded. ERROR' }, 'UNCHECKABLE'],
        ['no answer', { status: 'ERROR', rawOutput: 'connect ECONNREFUSED' }, 'ERROR'],
    ] as Array<[string, Partial<ScanResult>, string]>)('%s', (_what, result, kind) => {
        expect(answer(result)).toBe(kind);
    });

    it('has thirty seconds and one more a megabyte', () => {
        expect([scanTimeoutMs(1), scanTimeoutMs(100 * 1024 * 1024)]).toEqual([31_000, 130_000]);
    });
});

describe('at most two checks at once in a process', () => {
    it('the third waits for one to end, a failed one included', async () => {
        const started: number[] = [];
        const ends: Array<() => void> = [];
        const run = (n: number) =>
            fileCheckSlot(async () => {
                started.push(n);
                await new Promise<void>((resolve) => ends.push(resolve));
                if (n === 1) throw new Error('failed');
            }).catch(() => 'failed');
        const all = [run(1), run(2), run(3), run(4)];
        await new Promise((r) => setImmediate(r));
        expect([FILE_CHECK_CONCURRENCY, started]).toEqual([2, [1, 2]]);
        ends[0]!();
        await new Promise((r) => setImmediate(r));
        expect(started).toEqual([1, 2, 3]);
        ends[1]!();
        ends[2]!();
        await new Promise((r) => setImmediate(r));
        ends[3]!();
        expect(await Promise.all(all)).toEqual(['failed', undefined, undefined, undefined]);
    });
});

describe("an upload's headers", () => {
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
    const parse = (length: string | null, metadata: string) => parseTusCreation(new Headers({ ...(length === null ? {} : { 'upload-length': length }), 'upload-metadata': metadata }));

    it('the length and the metadata, the name in any script', () => {
        expect(parse('42', `filename ${b64('отчет.pdf')},parent ${b64('WORK_ITEM')},workItemId ${b64('i1')}`)).toEqual({
            byteCount: BigInt(42),
            metadata: { filename: 'отчет.pdf', parent: 'WORK_ITEM', workItemId: 'i1' },
        });
    });

    it.each([
        ['a deferred length', null, `filename ${b64('a')}`],
        ['a length that is not a number', '4x', `filename ${b64('a')}`],
        ['a key given twice', '4', `filename ${b64('a')},filename ${b64('b')}`],
        ['a value that is not base64', '4', 'filename not%base64'],
        ['three parts', '4', `filename ${b64('a')} more`],
    ])('refuses %s', (_what, length, metadata) => {
        expect(parse(length, metadata)).toBeNull();
    });

    it('refuses a request that names another method', () => {
        expect(parseTusCreation(new Headers({ 'upload-length': '4', 'upload-metadata': `filename ${b64('a')}`, 'x-http-method-override': 'GET' }))).toBeNull();
    });
});

describe("a stored file's name", () => {
    it.each([
        ['markup', '<b>plan</b>.pdf', 'plan.pdf'],
        ['control characters', 'a\u0000b\u001f.txt', 'ab.txt'],
        ['decomposed letters', 'cafe\u0301.txt', 'café.txt'],
        ['nothing left', '\u0007', 'file'],
        ['more than 255 characters', 'я'.repeat(300), 'я'.repeat(255)],
    ])('%s', (_what, raw, clean) => {
        expect(cleanFileName(raw)).toBe(clean);
    });
});

describe('a production process with PM_FILES=1', () => {
    const whole = { NODE_ENV: 'production', PM_FILES: '1', PM_FILE_UPLOAD_STAGING_PATH: '/data/pm-uploads', CLAMAV_HOST: 'clamav', STORAGE_PROVIDER: 'local' };

    it('starts with a staging volume, a scanner and a store', () => {
        expect(checkProductionPmFiles(whole)).toEqual({ ok: true });
        expect(checkProductionPmFiles({ ...whole, STORAGE_PROVIDER: 's3', S3_BUCKET: 'b' })).toEqual({ ok: true });
    });

    it.each([
        ['PM_FILE_UPLOAD_STAGING_PATH', { PM_FILE_UPLOAD_STAGING_PATH: undefined }],
        ['CLAMAV_HOST', { CLAMAV_HOST: undefined }],
        ['S3_BUCKET', { STORAGE_PROVIDER: 's3' }],
    ])('does not start without %s', (name, over) => {
        const outcome = checkProductionPmFiles({ ...whole, ...over });
        expect(outcome).toEqual({ ok: false, reason: expect.stringContaining(name) });
    });

    it('closed, or outside production, asks for nothing', () => {
        expect([checkProductionPmFiles({ NODE_ENV: 'production' }), checkProductionPmFiles({ NODE_ENV: 'development', PM_FILES: '1' })]).toEqual([{ ok: true }, { ok: true }]);
    });
});

describe('what may be served (A31b)', () => {
    const at = { tenantId: 't1', storedFileId: 'f1', createdAt: new Date('2026-12-22T00:00:00Z') };
    const clean = storedFileKey(at, 'pm-files');
    const held = storedFileKey(at, 'pm-held');

    it.each([
        ['a clean file', { check: 'CLEAN', allowedAt: null, storageKey: clean }, null],
        ['one a person allowed', { check: 'UNCHECKED', allowedAt: new Date(), storageKey: clean }, null],
        ['one still being checked', { check: 'PENDING', allowedAt: null, storageKey: null }, 'FILE_CHECKING'],
        ['a clean one with no key yet', { check: 'CLEAN', allowedAt: null, storageKey: null }, 'FILE_CHECKING'],
        ['a quarantined one', { check: 'QUARANTINED', allowedAt: null, storageKey: held }, 'FILE_HELD'],
        ['an unchecked one', { check: 'UNCHECKED', allowedAt: null, storageKey: held }, 'FILE_HELD'],
        ['a held object, whatever its row says', { check: 'CLEAN', allowedAt: new Date(), storageKey: held }, 'FILE_HELD'],
    ] as const)('%s', (_what, file, refusal) => {
        expect(servableRefusal(file)).toBe(refusal);
    });

    it('refuses with a 409 while the check runs and a 403 once held', () => {
        const refused = (file: Parameters<typeof servableRefusal>[0]) => {
            try {
                assertServable(file);
            } catch (err) {
                return [(err as { status: number }).status, (err as { details: { reason: string } }).details.reason];
            }
            return 'served';
        };
        expect([refused({ check: 'PENDING', allowedAt: null, storageKey: null }), refused({ check: 'QUARANTINED', allowedAt: null, storageKey: held }), refused({ check: 'CLEAN', allowedAt: null, storageKey: clean })]).toEqual([[409, 'FILE_CHECKING'], [403, 'FILE_HELD'], 'served']);
    });

    it('previews the four images and a PDF, never an SVG, a page or text', () => {
        expect(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'].map(previewKindOf)).toEqual(['image', 'image', 'image', 'image', 'pdf']);
        expect(['image/svg+xml', 'image/tiff', 'text/html', TEXT_PLAIN, OCTET_STREAM, null].map(previewKindOf)).toEqual([null, null, null, null, null, null]);
    });
});

describe("the local store's download token (A31b)", () => {
    const subject = { tenantId: 't1', attachmentId: 'a1', userId: 'u1' };
    const now = new Date('2026-12-22T10:00:00Z');
    const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);

    it('holds for its person, file and workspace for five minutes, and not before it was issued', () => {
        const token = createDownloadToken(subject, now);
        expect([0, 300, 301, -1].map((s) => downloadTokenHolds(token, subject, later(s)))).toEqual([true, true, false, false]);
        const others = [{ ...subject, userId: 'u2' }, { ...subject, attachmentId: 'a2' }, { ...subject, tenantId: 't2' }];
        expect(others.map((o) => downloadTokenHolds(token, o, now))).toEqual([false, false, false]);
    });

    it('is not made longer by changing when it was issued, nor by nonsense', () => {
        const [, mac] = createDownloadToken(subject, now).split('.');
        const forged = `${Math.floor(later(600).getTime() / 1000).toString(36)}.${mac}`;
        expect([forged, '', '.', `x.${mac}`, `${mac}`, 'a.b.c'].map((t) => downloadTokenHolds(t, subject, later(600)))).toEqual([false, false, false, false, false, false]);
    });
});

describe('a streamed file (A31b)', () => {
    const respond = (disposition: 'attachment' | 'inline', byteCount: number | null) => fileResponse({ body: Readable.from([Buffer.from('abc')]), contentType: 'image/webp', byteCount, fileName: 'план.webp', disposition });

    it('runs as nothing, is cached by its reader alone when shown, and never when downloaded', async () => {
        const shown = respond('inline', null);
        expect(await shown.text()).toBe('abc');
        expect(['content-type', 'x-content-type-options', 'content-security-policy', 'cross-origin-resource-policy', 'cache-control', 'content-length'].map((h) => shown.headers.get(h))).toEqual([
            'image/webp',
            'nosniff',
            "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
            'same-origin',
            'private, max-age=300',
            null,
        ]);
        const saved = respond('attachment', 3);
        expect([saved.headers.get('cache-control'), saved.headers.get('content-length'), saved.headers.get('content-disposition')?.split(';')[0]]).toEqual(['private, no-store', '3', 'attachment']);
    });
});
