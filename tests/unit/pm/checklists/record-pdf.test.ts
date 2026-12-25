/**
 * A checklist record's PDF draws stored text as text and nothing else, in the
 * reader's language (Islestone module A33d; Islestone's
 * `tests/unit/checklists/pdf-text-only.test.ts`, sub-phase 4.5c, same licensor).
 *
 * A remark and a title carrying markup, Markdown, a script link, control characters
 * and bidirectional overrides are drawn; the PDF's text layer carries the characters
 * inert, the control characters are gone, and the document holds one link (the
 * record's own page) and no script. A remark longer than a page is whole.
 *
 * A result's evidence (A32f) is named below its remark, a planted file name inert
 * like any stored text, with its size, state and hash; a picture it is given is
 * drawn, one past the bound is named with the reason, and the pictures are taken
 * in the order the document draws them.
 */
import sharp from 'sharp';

import { pdfEvidenceOf, type EvidenceFileRow } from '@/app-layer/usecases/pm/checklist-record-pdf';
import { picturesOf } from '@/app-layer/usecases/pm/checklist-record-pdf-file';

import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { reportWording } from '@/lib/pdf/wording';
import { PDF_IMAGES_MAX, renderChecklistRecordPdf, RECORD_PDF_NAMESPACE, type ChecklistRecordPdfInput } from '@/lib/pm/checklists/record-pdf';
import { pdfText } from '@/lib/pm/pdf-draw';
import type { ChecklistRecordData, ChecklistRecordResultData } from '@/lib/pm/checklists/record-types';

import { readPdf } from '../../../helpers/read-pdf';

const PLANTED = 'Before <script>alert(1)</script> **bold** [link](javascript:alert(1)) <img src=x onerror=alert(2)>\u0000\u0007\u001b[31m\u202Eevil\u202C after\nsecond line';
const LINK = 'https://app.example.test/t/acme/pm/checklists/records/rec1';
const HASH = 'c'.repeat(64);
const LONG = Array.from({ length: 180 }, (_, i) => `Ред ${i + 1} от забележката`).join('\n');

const result = (over: Partial<ChecklistRecordResultData>): ChecklistRecordResultData => ({
    id: 'r',
    value: 'PASSED',
    remark: null,
    workItem: null,
    workItemOpenedHere: false,
    recordedByUserId: 'u1',
    recordedAt: '2026-12-01T07:10:00.000Z',
    version: 1,
    evidence: { available: 0, checking: 0, held: 0 },
    gaps: [],
    ...over,
});
const check = (id: string, title: string, r: ChecklistRecordResultData) => ({ id, checkKey: id, title, guidance: null, evidenceRequired: false, failNeedsWorkItem: false, notApplicableAllowed: true, workItemTypeId: null, result: r });

const RECORD: ChecklistRecordData = {
    id: 'rec1',
    projectId: 'p1',
    checklistId: 'cl1',
    checklistName: 'Обход на обекта',
    versionNumber: 3,
    name: 'Седмичен <i>обход</i>',
    status: 'COMPLETED',
    workItemId: 'w7',
    startedByUserId: 'u1',
    startedAt: '2026-12-01T07:00:00.000Z',
    completedAt: '2026-12-02T15:30:00.000Z',
    cancelledAt: null,
    counts: { checks: 2, recorded: 2, passed: 1, failed: 1, notApplicable: 0 },
    project: { id: 'p1', name: 'Сграда А', keyPrefix: 'ISL', archived: false },
    recipientListId: null,
    workItem: { id: 'w7', key: null, title: null },
    completedByUserId: 'u-gone',
    cancelledByUserId: null,
    cancelReason: null,
    contentHash: HASH,
    supersedesChecklistRecordId: null,
    version: 2,
    newerVersionNumber: null,
    sections: [
        {
            id: 's1',
            sectionKey: 's1',
            title: 'Достъп',
            signOffRequired: true,
            state: 'signed',
            waitsFor: null,
            signOff: { id: 'so', signerUserId: 'u2', signedByUserId: 'u2', signedAt: '2026-12-02T15:00:00.000Z', resultsHash: 'd'.repeat(64), ready: true, carried: false },
            checks: [
                check('c1', 'Табела <b>на входа</b>', result({ remark: PLANTED })),
                check('c2', 'Ограда', result({ value: 'FAILED', remark: LONG, workItem: { id: 'w8', key: 'ISL-8', title: 'Поправи оградата' }, workItemOpenedHere: true })),
            ],
        },
    ],
    removed: [
        { id: 'old', checkTitle: 'Стара проверка', sectionTitle: 'Достъп', removedInVersionNumber: 3, value: 'NOT_APPLICABLE', remark: null, workItem: null, recordedByUserId: 'u1', recordedAt: '2026-12-01T07:05:00.000Z', evidence: { available: 0, checking: 0, held: 0 } },
    ],
    missing: [],
    people: { u1: 'Мария Иванова', u2: 'Георги Петров' },
    viewer: { record: false, openWorkItem: false, edit: false, manage: false, complete: false, signs: [] },
};

async function render(locale: 'en' | 'bg', extra: Partial<ChecklistRecordPdfInput> = {}) {
    const bytes = await renderChecklistRecordPdf({
        record: RECORD,
        workspaceName: 'Акме <b>ООД</b>',
        link: LINK,
        generatedAt: new Date('2026-12-03T09:00:00.000Z'),
        wording: await reportWording(locale),
        words: await workspaceTranslator(locale, RECORD_PDF_NAMESPACE),
        ...extra,
    });
    const { text, numpages } = await readPdf(bytes);
    return { raw: bytes.toString('latin1'), text, pages: numpages };
}

describe('pdfText', () => {
    it('drops control characters and bidirectional overrides, keeps line breaks and markup characters', () => {
        expect(pdfText('a\u0000b\u0007c\u001bd\u202Ee\u202Cf\r\ng<h>')).toBe('abcdef\ng<h>');
    });
});

describe("a completed record's PDF", () => {
    let en: Awaited<ReturnType<typeof render>>;
    let bg: Awaited<ReturnType<typeof render>>;
    beforeAll(async () => {
        en = await render('en');
        bg = await render('bg');
    }, 60_000);

    it('reads planted markup and Markdown as the characters they are', () => {
        const wanted = ['<script>alert(1)</script>', '**bold**', '[link](javascript:alert(1))', 'Табела <b>на входа</b>', 'Седмичен <i>обход</i>'];
        expect(wanted.filter((w) => !en.text.includes(w))).toEqual([]);
    });

    it('drops control characters and bidirectional overrides, and keeps line breaks', () => {
        expect(en.text).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E]/);
        expect(en.text).toMatch(/evil after\s*\n\s*second line/);
    });

    it('holds one link, to the record, and nothing that runs', () => {
        const uris = [...en.raw.matchAll(/\/URI\s*\(([^)]*)\)/g)].map((m) => m[1]);
        expect(uris).toEqual([LINK]);
        expect(en.raw).not.toMatch(/\/JavaScript|\/JS\s|\/Launch|\/OpenAction/);
    });

    it('says who signed, who completed (a former member too), what a hidden item is, and the content hash in full', () => {
        const flat = en.text.replace(/\s+/g, ' ');
        const wanted = ['Signed off by Георги Петров', 'Former member', 'A work item that was deleted or is not visible', 'ISL-8 Поправи оградата (opened from this check)', HASH, 'Removed in later versions', 'removed in version 3'];
        expect(wanted.filter((w) => !flat.includes(w))).toEqual([]);
    });

    it('never cuts a remark that does not fit a page, and adds no blank page', () => {
        const missing = LONG.split('\n').filter((l) => !en.text.includes(l));
        expect(missing).toEqual([]);
        expect(en.pages).toBeGreaterThan(3);
        expect(en.text).toContain(`Page ${en.pages - 1} of ${en.pages - 1}`);
    });

    it('is worded in the reader\'s language, in the embedded font', () => {
        const flat = bg.text.replace(/\s+/g, ' ');
        const wanted = ['Протокол по контролен списък', 'Заверен от Георги Петров', 'Неуспешна', 'Премахнати в по-нови версии', 'Забележка'];
        expect(wanted.filter((w) => !flat.includes(w))).toEqual([]);
        expect(bg.raw).not.toMatch(/\/BaseFont\s*\/(Helvetica|Times|Courier)/);
    });
});

describe("a result's evidence in the PDF", () => {
    const row = (id: string, over: Partial<EvidenceFileRow> = {}): EvidenceFileRow => ({
        id,
        fileName: `${id}.jpg`,
        byteCount: BigInt(2048),
        sha256: 'e'.repeat(64),
        check: 'CLEAN',
        allowedAt: null,
        storageKey: `pm/t1/${id}`,
        contentType: 'image/jpeg',
        previewKey: `pm/t1/${id}-copy`,
        provider: 'LOCAL',
        ...over,
    });
    const rec = {
        ...RECORD,
        sections: RECORD.sections.map((s) => ({ ...s, checks: s.checks.map((c, i) => ({ ...c, result: { ...c.result!, id: `r${i + 1}` } })) })),
    };

    it('names each file with its size, state and hash, below the remark, in the reader\'s language', async () => {
        const evidence = pdfEvidenceOf(
            new Map([
                ['r1', [row('gate', { fileName: 'Порта <b>1</b>\u202Egpj.exe' }), row('held', { check: 'QUARANTINED', previewKey: null }), row('slow', { check: 'PENDING', storageKey: null, sha256: null, previewKey: null })]],
                ['r2', [row('kept', { check: 'UNCHECKED', allowedAt: new Date('2026-12-01T00:00:00.000Z'), previewKey: null }), row('open', { check: 'UNCHECKED', previewKey: null })]],
                ['old', [row('before')]],
            ]),
            new Set(['before']),
        );
        const read = await render('en', { record: rec, evidence });
        const flat = read.text.replace(/\s+/g, ' ');
        const wanted = ['Evidence', 'Порта <b>1</b>gpj.exe', 'before.jpg', 'e'.repeat(64)];
        expect(wanted.filter((w) => !flat.includes(w))).toEqual([]);
        expect([...evidence.values()].flat().map((f) => f.state)).toEqual(['available', 'quarantined', 'checking', 'allowed', 'unchecked', 'available']);
        // Below its own remark, above the next check.
        const order = ['second line', 'Порта', 'Ограда', 'kept.jpg', 'Removed in later versions', 'before.jpg'].map((w) => flat.indexOf(w));
        expect(order).toEqual([...order].sort((x, y) => x - y));
        expect(order).not.toContain(-1);
        const said = await workspaceTranslator('en', RECORD_PDF_NAMESPACE);
        expect(flat).toContain(said('imageOmitted', { max: PDF_IMAGES_MAX }));
        const bulgarian = (await render('bg', { record: rec, evidence })).text.replace(/\s+/g, ' ');
        expect(bulgarian).toContain((await workspaceTranslator('bg', RECORD_PDF_NAMESPACE))('evidence'));
    });

    it('draws the pictures it is given and no other', async () => {
        const evidence = pdfEvidenceOf(new Map([['r1', [row('gate'), row('door')]]]));
        const data = await sharp({ create: { width: 900, height: 1600, channels: 3, background: '#336699' } }).jpeg().toBuffer();
        const drawn = (raw: string) => (raw.match(/\/Subtype\s*\/Image/g) ?? []).length;
        const none = await render('en', { record: rec, evidence });
        const one = await render('en', { record: rec, evidence, images: new Map([['gate', { data, width: 900, height: 1600 }]]) });
        expect(drawn(one.raw) - drawn(none.raw)).toBe(1);
        expect(one.text).toContain('door.jpg');
    });

    it('takes the available pictures in the order it draws them, and names those past the bound', () => {
        const many = Array.from({ length: PDF_IMAGES_MAX }, (_, i) => row(`p${i}`));
        const evidence = new Map([
            ['old', [row('last')]],
            ['r2', many],
            ['r1', [row('first'), row('held', { check: 'QUARANTINED' }), row('let-out', { check: 'UNCHECKED', allowedAt: new Date() }), row('document', { previewKey: null })]],
        ]);
        const { draw, omitted } = picturesOf(rec, evidence);
        expect(draw.map((f) => f.id)).toEqual(['first', ...many.slice(0, PDF_IMAGES_MAX - 1).map((f) => f.id)]);
        expect([...omitted]).toEqual([`p${PDF_IMAGES_MAX - 1}`, 'last']);
    });
});
