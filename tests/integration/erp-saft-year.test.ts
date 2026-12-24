/**
 * The yearly SAF-T file of a small synthetic company (Inflect Business P19),
 * against the real database: a laptop kept all year, one sold in September
 * and one bought in December that nobody uses yet, over twelve months closed
 * through the close's own commands. Every figure is worked out here by hand.
 */
import { writeFileSync } from 'fs';
import { prismaTestClient } from '../helpers/db';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { saftWorld, months } from '../helpers/erp-saft-world';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { getErpSaftReadiness } from '@/app-layer/usecases/erp/saft/readiness';
import { listErpSaftMappings, setErpSaftMappings } from '@/app-layer/usecases/erp/saft/mappings';
import { withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { saftFileName } from '@/lib/erp/saft/file-names';
import { validateSaft } from '@/lib/erp/saft/validator';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma = prismaTestClient();
jest.setTimeout(900_000);
const s = saftWorld(prisma, 'erpsaftyear');
const OWN = '999999995';
let book: AssetBook;

/** Only the date moves: a year is closed, returned and filed after it ends. */
const inJanuary = () => jest.useFakeTimers({
    now: new Date('2027-01-20T10:00:00Z'),
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
});

const blockersOf = (p: { findings: ReadonlyArray<{ severity: string; code: string }> }) => p.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code);
const contentOf = (p: { content: unknown }) => p.content as { ties: Array<{ code: string; file: string; books: string }> };

beforeAll(async () => {
    await s.w.setUp();
    book = await s.openBook('SY1', OWN, months(2026));
    await s.f.approveRules(book.bookId, 'SAF_T', '2026');
    await s.a.owned(book, '2026-02-10', 120_000);
    const sold = await s.a.owned(book, '2026-03-05', 240_000);
    await s.a.owned(book, '2026-12-10', 50_000, { inServiceOn: '2027-01-05' });
    for (const b of await prisma.erpSupplierBill.findMany({ where: { bookId: book.bookId }, select: { id: true } })) await s.t.classify(book, 'SUPPLIER_BILL', b.id, 'IN_DOM_20');
    await s.describeCompany(book);
    await s.describeParties(book);
    for (const periodCode of months(2026)) {
        if (periodCode > '2026-01') await s.a.charge(book, periodCode);
        if (periodCode === '2026-09') await s.a.changed(book, sold.id, '2026-09-30', { kind: 'DISPOSAL', proceedsMinor: 150_000, proceedsAccount: '499' });
        if (periodCode !== '2026-12') await s.closeMonth(book, periodCode);
    }
});
afterAll(async () => {
    jest.useRealTimers();
    await s.tearDown();
    await prisma.$disconnect();
});

describe('a year with three assets', () => {
    it('waits for every month to be closed, and for each class to have its category', async () => {
        const r = await getErpSaftReadiness(await s.t.as('reader'), { bookId: book.bookId, periodLabel: '2026' });
        expect(r).toMatchObject({ datasetKind: 'ANNUAL', ready: false });
        expect(r.gaps).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'PERIOD_NOT_LOCKED' }), { code: 'ASSET_CLASS_UNMAPPED', count: 1, subjects: ['COMP'] }]));
        expect(await reasonOf(s.f.draft(book.bookId, 'SAF_T', '2026'))).toBe('ERP_SAFT_PERIOD_NOT_LOCKED');
    });

    it('becomes one valid file that stands where the register and the ledger stand', async () => {
        inJanuary();
        await s.mapCodes(book);
        await s.closeYear(book, '2026');
        const packet = await s.f.draft(book.bookId, 'SAF_T', '2026');
        expect(blockersOf(packet)).toEqual([]);
        const bytes = await s.fileOf(packet.id);
        if (process.env.WRITE_SAFT_FIXTURES) writeFileSync('tests/fixtures/erp-saft/generated/annual_2026.xml', bytes);
        const v = validateSaft(bytes, { datasetKind: 'ANNUAL', periodLabel: '2026', taxpayerId: OWN, fileName: saftFileName(OWN, '2026') });
        expect({ status: v.status, errors: v.findings.filter((x) => x.severity === 'ERROR') }).toEqual({ status: 'VALID', errors: [] });
        // Bought and charged March to December; bought, charged April to September and sold; bought.
        expect(v.counts).toMatchObject({ assets: 3, assetTransactions: 11 + 8 + 1 });

        const xml = bytes.toString('utf8').replace(/>\n/g, '>').replaceAll('nsSAFT:', '');
        const assets = xml.split('<Asset>').slice(1);
        // 1200.00 less ten months of 100.00: the first charge is the month after it went into use.
        expect(assets[0]).toContain('<BookValueEnd>200.00</BookValueEnd>');
        expect(assets[0]).toContain('<AcquisitionAndProductionCostsEnd>1200.00</AcquisitionAndProductionCostsEnd>');
        // Sold, so nothing of it is left; 2400.00 of cost went with it.
        expect(assets[1]).toContain('<BookValueEnd>0.00</BookValueEnd>');
        expect(assets[1]).toContain('<AssetDisposal>2400.00</AssetDisposal>');
        expect(assets[2]).toContain('<NonDepreciableAssetDetails>');
        expect(contentOf(packet).ties).toEqual(expect.arrayContaining([
            // Costs of 1700.00 still held less 1000.00 written off.
            { code: 'ASSET_BALANCE', file: '70000', books: '70000' },
        ]));
        // Tax category IV at 50% for the eleven months from the month of use.
        expect(assets[0]).toMatch(/<NumberMonthsDepreciationDuring>11<\/NumberMonthsDepreciationDuring>\s*<DepreciationForPeriod>550\.00</);
    });

    it('an account of assets with a balance and nothing in the register behind it stops the file, and is named', async () => {
        const clerk = await s.t.as('clerk');
        const state = async () => {
            const { items } = await listErpSaftMappings(clerk, { bookId: book.bookId, mappingKind: 'ACCOUNT', limit: 100 });
            return items.find((i) => i.sourceKey === '499') as (typeof items)[number];
        };
        const mapTo = async (targetCode: string | null) => {
            const { detail, revision } = await state();
            await setErpSaftMappings(clerk, { bookId: book.bookId, mappingKind: 'ACCOUNT', changes: [{ sourceKey: '499', targetCode, detail, expectedRevision: revision }] });
        };
        const withdraw = async () => {
            const open = await prisma.erpFilingPacket.findFirstOrThrow({ where: { bookId: book.bookId, periodLabel: '2026', packetStatus: { not: 'WITHDRAWN' } }, select: { id: true, version: true } });
            await withdrawErpFilingPacket(clerk, open.id, { expectedVersion: open.version, code: 'PREPARED_IN_ERROR' });
        };
        const before = (await state()).targetCode;
        await withdraw();
        // The company says its own 499 is what the agency calls machines; the register holds no machine on it.
        await mapTo('205');
        const packet = await s.f.draft(book.bookId, 'SAF_T', '2026');
        expect(packet.findings.filter((x) => x.severity === 'BLOCKER')).toEqual([expect.objectContaining({ code: 'ASSET_ACCOUNT_UNREGISTERED', subject: '499' })]);
        await withdraw();
        await mapTo(before);
        expect(blockersOf(await s.f.draft(book.bookId, 'SAF_T', '2026'))).toEqual([]);
    });

    it('its months carry the sale of an asset and the transfer of the result', async () => {
        for (const periodLabel of ['2026-09', '2026-12']) {
            const packet = await s.f.draft(book.bookId, 'SAF_T', periodLabel);
            expect(blockersOf(packet)).toEqual([]);
            const { ties } = contentOf(packet);
            expect(ties.filter((x) => x.file !== x.books)).toEqual([]);
        }
    });

    it('a company that owned nothing all year has no list to file', async () => {
        const quiet = await s.openBook('SY2', '200000803', months(2026));
        await s.f.approveRules(quiet.bookId, 'SAF_T', '2026');
        await s.describeCompany(quiet);
        for (const periodCode of months(2026)) {
            await s.t.approved(quiet, 'VAT_RETURN', periodCode);
            const p = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: quiet.bookId, periodCode }, select: { id: true, version: true } });
            await closeErpFiscalPeriod(await s.t.as('controller'), p.id, { expectedVersion: p.version });
        }
        const packet = await s.f.draft(quiet.bookId, 'SAF_T', '2026');
        expect(blockersOf(packet)).toEqual(['NO_ASSETS_IN_YEAR']);
    });
});
