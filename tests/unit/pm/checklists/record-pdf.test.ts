/**
 * A checklist record's PDF draws stored text as text and nothing else, in the
 * reader's language (Islestone module A33d; Islestone's
 * `tests/unit/checklists/pdf-text-only.test.ts`, sub-phase 4.5c, same licensor).
 *
 * A remark and a title carrying markup, Markdown, a script link, control characters
 * and bidirectional overrides are drawn; the PDF's text layer carries the characters
 * inert, the control characters are gone, and the document holds one link (the
 * record's own page) and no script. A remark longer than a page is whole.
 */
import pdfParse from 'pdf-parse/lib/pdf-parse.js';

import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { reportWording } from '@/lib/pdf/wording';
import { renderChecklistRecordPdf, pdfText, RECORD_PDF_NAMESPACE } from '@/lib/pm/checklists/record-pdf';
import type { ChecklistRecordData, ChecklistRecordResultData } from '@/lib/pm/checklists/record-types';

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

async function render(locale: 'en' | 'bg') {
    const bytes = await renderChecklistRecordPdf({
        record: RECORD,
        workspaceName: 'Акме <b>ООД</b>',
        link: LINK,
        generatedAt: new Date('2026-12-03T09:00:00.000Z'),
        wording: await reportWording(locale),
        words: await workspaceTranslator(locale, RECORD_PDF_NAMESPACE),
    });
    const { text, numpages } = await pdfParse(bytes);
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
