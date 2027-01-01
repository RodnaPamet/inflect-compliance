/**
 * The ERP restore manifest, the check rules and the operator's script
 * (Inflect Business P27, rule 13). A mistyped manifest must be refused, never
 * read as an empty one, and a check that is missing never counts as passed.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
    ERP_NUMBER_MAX,
    ERP_RESTORE_CHECK_IDS_MAX,
    ERP_RESTORE_CHECK_KINDS,
    ERP_RESTORE_MANIFEST_CONTRACT,
    ERP_RESTORE_MANIFEST_MAX,
    ErpRestoreManifestError,
    lostEffectReference,
    manifestCounts,
    parseErpRestoreManifest,
    paymentEffectBatch,
    restoreCheck,
    restoreChecksPass,
    unexplainedNumbers,
} from '@/lib/erp/restore-hold';
import { main } from '../../../scripts/erp-restore-hold';

const HASH = 'a'.repeat(64);
const books = [{ bookId: 'book-1', highestNumber: 42 }];
const invoice = { kind: 'SALES_DOCUMENT', bookId: 'book-1', reference: 'doc-42', sourceReference: 'INV-7', day: '2026-02-10', documentNumber: 42 };
const payment = { kind: 'PAYMENT_BATCH', bookId: 'book-1', reference: 'batch-1', sourceReference: 'item-1', day: '2026-02-11' };
const manifest = (over: Record<string, unknown> = {}) => ({ contract: ERP_RESTORE_MANIFEST_CONTRACT, books, effects: [invoice], ...over });

function codeOf(value: unknown): string {
    try {
        parseErpRestoreManifest(value);
    } catch (err) {
        if (err instanceof ErpRestoreManifestError) return err.code;
        throw err;
    }
    return 'parsed';
}

describe('the manifest', () => {
    it('is read whole, put in order, and counted by kind', () => {
        const parsed = parseErpRestoreManifest(manifest({
            books: [{ bookId: 'book-2', highestNumber: 0 }, ...books],
            effects: [{ ...invoice, voidCode: 'DUPLICATE', contentSha256: HASH, artifactSha256: HASH, grossMinor: 12000 }, { ...payment, sourceReference: 'item-2' }, payment],
        }));
        expect(parsed.books.map((b) => b.bookId)).toEqual(['book-1', 'book-2']);
        expect(parsed.effects.map(lostEffectReference)).toEqual(['batch-1:item-1', 'batch-1:item-2', 'doc-42']);
        expect(parsed.effects[2]).toMatchObject({ documentKind: 'INVOICE', voidCode: 'DUPLICATE', grossMinor: 12000 });
        expect(manifestCounts(parsed)).toEqual({ books: 2, salesDocuments: 1, payments: 2, filings: 0, declarations: 0, registerRecords: 0 });
        expect(paymentEffectBatch('batch-1:item-1', 'item-1')).toBe('batch-1');
        // Parsing what was stored gives the same again.
        expect(parseErpRestoreManifest(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    });

    it.each<[string, unknown]>([
        ['SHAPE', null],
        ['SHAPE', [manifest()]],
        ['CONTRACT', manifest({ contract: 'crm-restore-manifest/1' })],
        ['UNKNOWN_MEMBER', manifest({ effect: [invoice] })],
        ['UNKNOWN_MEMBER', manifest({ effects: [{ ...invoice, customer: 'Somebody' }] })],
        ['BOOKS', manifest({ books: undefined })],
        ['EFFECTS', manifest({ effects: undefined })],
        ['EFFECTS', manifest({ effects: Array.from({ length: ERP_RESTORE_MANIFEST_MAX + 1 }, () => invoice) })],
        ['BOOK_ID', manifest({ books: [{ bookId: 'book 1', highestNumber: 1 }] })],
        ['BOOK_TWICE', manifest({ books: [...books, ...books] })],
        ['BOOK_HIGHEST', manifest({ books: [{ bookId: 'book-1' }] })],
        ['BOOK_HIGHEST', manifest({ books: [{ bookId: 'book-1', highestNumber: ERP_NUMBER_MAX + 1 }] })],
        // A number above the highest said to be given means one of the two is wrong.
        ['BOOK_HIGHEST', manifest({ books: [{ bookId: 'book-1', highestNumber: 41 }] })],
        ['EFFECT_BOOK_UNLISTED', manifest({ books: [{ bookId: 'book-2', highestNumber: 42 }] })],
        ['EFFECT_KIND', manifest({ effects: [{ ...invoice, kind: 'INVOICE' }] })],
        ['EFFECT_REFERENCE', manifest({ effects: [{ ...invoice, reference: 'the big invoice' }] })],
        ['EFFECT_SOURCE', manifest({ effects: [{ ...invoice, sourceReference: '' }] })],
        ['EFFECT_DAY', manifest({ effects: [{ ...invoice, day: '2026-02-30' }] })],
        ['EFFECT_NUMBER', manifest({ effects: [{ ...invoice, documentNumber: '42' }] })],
        ['EFFECT_DOCUMENT_KIND', manifest({ effects: [{ ...invoice, documentKind: 'RECEIPT' }] })],
        ['EFFECT_VOID', manifest({ effects: [{ ...invoice, voidCode: 'OTHER' }] })],
        ['EFFECT_HASH', manifest({ effects: [{ ...invoice, contentSha256: 'A'.repeat(64) }] })],
        ['EFFECT_GROSS', manifest({ effects: [{ ...invoice, grossMinor: 120.5 }] })],
        ['EFFECT_NOT_A_DOCUMENT', manifest({ effects: [{ ...payment, documentNumber: 1 }] })],
        ['EFFECT_TWICE', manifest({ effects: [payment, payment] })],
        ['NUMBER_TWICE', manifest({ effects: [invoice, { ...invoice, reference: 'doc-43' }] })],
    ])('is refused with %s', (code, value) => {
        expect(codeOf(value)).toBe(code);
    });
});

describe('the checks', () => {
    const passing = () => ERP_RESTORE_CHECK_KINDS.map((kind) => restoreCheck(kind, [], {}));

    it('release only when each kind is there once and passed', () => {
        expect(restoreChecksPass(passing())).toBe(true);
        expect(restoreChecksPass([])).toBe(false);
        expect(restoreChecksPass(passing().slice(1))).toBe(false);
        expect(restoreChecksPass([...passing().slice(1), passing()[1]])).toBe(false);
        expect(restoreChecksPass([restoreCheck('DOCUMENTS', ['LOST_EFFECT_OPEN'], {}), ...passing().slice(1)])).toBe(false);
        // A stored row that says passed beside a code is not a pass.
        expect(restoreChecksPass([{ ...passing()[0], codes: ['JOURNAL_MISSING'] }, ...passing().slice(1)])).toBe(false);
    });

    it('name a bounded list of ids, each once', () => {
        const ids = Array.from({ length: 50 }, (_, i) => `id-${i}`);
        const check = restoreCheck('STOCK', ['STOCK_DIFFERS', 'STOCK_DIFFERS'], { different: 50 }, ['id-0', ...ids]);
        expect(check).toMatchObject({ passed: false, codes: ['STOCK_DIFFERS'] });
        expect(check.ids).toEqual(ids.slice(0, ERP_RESTORE_CHECK_IDS_MAX));
    });

    it('find a number that nothing accounts for', () => {
        const window = { lastKept: 41, highest: 44, carried: [], settled: [], open: [] };
        expect(unexplainedNumbers(window)).toEqual({ count: 3, first: 42 });
        expect(unexplainedNumbers({ ...window, carried: [42], settled: [44] })).toEqual({ count: 1, first: 43 });
        expect(unexplainedNumbers({ ...window, carried: [42], settled: [44], open: [43] })).toEqual({ count: 0, first: null });
        // The backup knows a later number than the manifest: nothing is missing.
        expect(unexplainedNumbers({ ...window, lastKept: 50 })).toEqual({ count: 0, first: null });
        // One number told twice is one number.
        expect(unexplainedNumbers({ ...window, carried: [42, 43], settled: [42] })).toEqual({ count: 1, first: 44 });
    });

    it('start a book that had given nothing at the lowest number named', () => {
        const none = { lastKept: null, carried: [], settled: [], open: [] };
        expect(unexplainedNumbers({ ...none, highest: 0 })).toEqual({ count: 0, first: null });
        expect(unexplainedNumbers({ ...none, highest: 502, carried: [500], open: [502] })).toEqual({ count: 1, first: 501 });
        // Nobody named even one of its documents: the last one is missing at least.
        expect(unexplainedNumbers({ ...none, highest: 7 })).toEqual({ count: 1, first: 7 });
    });
});

describe('the operator script', () => {
    const dir = mkdtempSync(join(tmpdir(), 'erp-restore-'));
    const said = { out: '', err: '' };
    const file = (name: string, content: string) => {
        const path = join(dir, name);
        writeFileSync(path, content);
        return path;
    };
    beforeEach(() => {
        Object.assign(said, { out: '', err: '' });
        jest.spyOn(process.stdout, 'write').mockImplementation((s) => { said.out += String(s); return true; });
        jest.spyOn(process.stderr, 'write').mockImplementation((s) => { said.err += String(s); return true; });
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const args = (path: string, at = '2026-02-10T02:00:00Z') => ['--tenant', 'synthetic-ltd', '--restored-from', at, '--manifest', path];

    it('prints counts and nothing that names anybody, and writes nothing without --confirm', async () => {
        const code = await main(args(file('ok.json', JSON.stringify(manifest({ effects: [invoice, payment] })))));
        expect([code, said.err]).toEqual([0, '']);
        expect(JSON.parse(said.out)).toEqual({ preflight: true, manifest: { books: 1, salesDocuments: 1, payments: 1, filings: 0, declarations: 0, registerRecords: 0 } });
    });

    it('refuses a missing argument, a time with no zone and a manifest it cannot read', async () => {
        const good = file('good.json', JSON.stringify(manifest()));
        expect(await main(['--tenant', 'synthetic-ltd'])).toBe(2);
        expect(said.err).toMatch(/^usage:/);
        expect(await main(args(good, '2026-02-10T02:00:00'))).toBe(2);
        expect(said.err).toContain('not a time with its zone');
        expect(await main(args(file('bad.json', '{')))).toBe(2);
        expect(await main(args(join(dir, 'absent.json')))).toBe(2);
        expect(said.err.match(/could not be read as JSON/g)).toHaveLength(2);
        expect(await main(args(file('wrong.json', JSON.stringify(manifest({ effects: [{ ...invoice, day: 'soon' }] })))))).toBe(2);
        expect(said.err).toContain('(EFFECT_DAY)');
        expect(said.out).toBe('');
    });
});
